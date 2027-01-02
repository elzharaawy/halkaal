import { schema } from '@tably/db/pg';
import {
  addDays,
  writeOffTotals,
  type writeOffAnswerSchema,
  type WriteOffInput,
  type WriteOffRegister,
  type WriteOffRequest,
  type WriteOffRow,
} from '@tably/domain';
import { guestCreditWriteOffEntry } from '@tably/ledger';
import { checkDebtPayment } from '@tably/pos-core';
import {
  and,
  arrayContains,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, conflict } from '../authz';
import type { Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { balanceOf, nameOf } from '../finance/bank';
import { namedAccount } from '../finance/payables';
import type { LedgerService } from '../ledger/ledger-service';
import { relaysBehind } from '../relay/behind';
import {
  assertNotOwn,
  businessDay,
  dayOfBusiness,
  idsOf,
  keptId,
  loadAccounts,
  lockAccount,
  lockCustomers,
  owedCode,
  peopleOf,
  type Account,
} from './accounts';
import { currencyOf } from './desk';

/*
 * Giving up a debt (docs/phase-9-plan.md §6): a request posts nothing and is answered once. The yes writes the write-off
 * with the request's own id, so one request cannot post twice. Whoever answers holds the customers of the business, then
 * the account, then the request: the order a merge and a deletion take them in.
 */

const { guestCreditEntries, memberships, roles, users, writeOffRequests } = schema;
type Request = typeof writeOffRequests.$inferSelect;

/**
 * Nobody but this person can sign in to HQ and may write off debts for all locations: they may agree to their own request.
 * Whoever owes it (`debtorUserId`, a member of staff) may not agree, so they do not count.
 */
export async function isAlone(
  tx: Tx,
  userId: string,
  businessId: string,
  debtorUserId: string | null = null,
): Promise<boolean> {
  const [other] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        ne(memberships.userId, userId),
        debtorUserId ? ne(memberships.userId, debtorUserId) : undefined,
        eq(memberships.isActive, true),
        isNull(memberships.locationId),
        or(isNull(memberships.businessId), eq(memberships.businessId, businessId)),
        eq(users.isActive, true),
        isNotNull(users.email),
        isNotNull(users.passwordHash),
        arrayContains(roles.permissions, ['customers:write_off']),
      ),
    )
    .limit(1);
  return !other;
}

/** The reader may agree to write-offs, and is the only one who may. */
export const mayAgreeAlone = async (
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  debtorUserId: string | null = null,
) =>
  c.perms.includes('customers:write_off') &&
  c.lid === null &&
  (c.bid === null || c.bid === businessId) &&
  c.sub !== debtorUserId &&
  (await isAlone(tx, c.sub, businessId, debtorUserId));

async function requestsWhere(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  where: SQL | undefined,
): Promise<WriteOffRequest[]> {
  const rows = await tx
    .select()
    .from(writeOffRequests)
    .where(and(eq(writeOffRequests.businessId, businessId), where))
    .orderBy(desc(writeOffRequests.askedAt), desc(writeOffRequests.id));
  const people = await peopleOf(
    tx,
    rows.map((r) => r.customerId),
  );
  const accounts = await loadAccounts(tx, businessId, [
    ...new Set([...people.values()].map((p) => p.id)),
  ]);
  return rows.map((r) => {
    const who = people.get(r.customerId)!;
    return {
      id: r.id,
      customerId: who.erased ? null : who.id,
      customerName: who.name,
      staff: who.userId !== null,
      amountMinor: r.amountMinor,
      reason: r.reason,
      owedMinor: r.owedMinor,
      owedNowMinor: accounts.get(who.id)?.owedMinor ?? 0,
      askedByName: r.askedByName,
      askedAt: r.askedAt.toISOString(),
      mine: r.askedByUserId === c.sub,
      ownDebt: who.userId === c.sub,
      status: r.status,
      decidedByName: r.decidedByName,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
    };
  });
}

/** What waits for these customers (a kept one and the copies merged into them). */
export const waitingFor = (tx: Tx, c: AccessClaims, businessId: string, ids: readonly string[]) =>
  requestsWhere(
    tx,
    c,
    businessId,
    and(eq(writeOffRequests.status, 'waiting'), inArray(writeOffRequests.customerId, [...ids])),
  );

/** Ask for a write-off of an account the caller holds (`lockAccount`). Sent twice, it waits once. */
export async function askWriteOff(
  tx: Tx,
  c: AccessClaims,
  customer: { id: string; businessId: string; name: string },
  owedMinor: number,
  b: { id: string; amountMinor: number; reason: string },
): Promise<{ request: Request; isNew: boolean }> {
  await assertNotOwn(tx, customer.id, [c.sub], 'writes off');
  const [before] = await tx.select().from(writeOffRequests).where(eq(writeOffRequests.id, b.id));
  const [entry] = await tx.select().from(guestCreditEntries).where(eq(guestCreditEntries.id, b.id));
  if (before) {
    if (
      before.askedByUserId !== c.sub ||
      before.amountMinor !== b.amountMinor ||
      (await keptId(tx, before.customerId)) !== customer.id
    )
      throw conflict('That id belongs to another record', 'ID_TAKEN');
    if (entry?.undoneAt) throw conflict('That record was undone: start again', 'ALREADY_UNDONE');
    return { request: before, isNew: false };
  }
  if (entry) throw conflict('That id belongs to another record', 'ID_TAKEN');
  const [waiting] = await tx
    .select()
    .from(writeOffRequests)
    .where(
      and(
        inArray(writeOffRequests.customerId, await idsOf(tx, customer.id)),
        eq(writeOffRequests.status, 'waiting'),
      ),
    );
  if (waiting)
    throw conflict(
      `${waiting.askedByName} already asked for a write-off for ${customer.name}: it waits for an answer`,
      'ALREADY_WAITING',
    );
  checkDebtPayment(b.amountMinor, owedMinor, customer.name);
  const [request] = await tx
    .insert(writeOffRequests)
    .values({
      id: b.id,
      orgId: c.org,
      businessId: customer.businessId,
      customerId: customer.id,
      amountMinor: b.amountMinor,
      reason: b.reason,
      owedMinor,
      askedByUserId: c.sub,
      askedByMembershipId: c.mid,
      askedByName: await nameOf(tx, c.sub),
    })
    .returning();
  return { request: request!, isNew: true };
}

/** The request, held with its customer and account, and still waiting. */
export async function holdRequest(tx: Tx, id: string) {
  const read = async (lock: boolean) => {
    const query = tx.select().from(writeOffRequests).where(eq(writeOffRequests.id, id));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('Request not found');
    return row;
  };
  const { businessId, customerId } = await read(false);
  await lockCustomers(tx, businessId);
  const kept = await keptId(tx, customerId);
  await lockAccount(tx, kept);
  const request = await read(true);
  if (request.status !== 'waiting')
    throw conflict(`${request.decidedByName} already answered this request`, 'ALREADY_DECIDED');
  return { request, customerId: kept };
}

async function decide(
  tx: Tx,
  c: AccessClaims,
  request: Request,
  status: 'approved' | 'rejected' | 'withdrawn',
  note: string | null = null,
) {
  const byName = await nameOf(tx, c.sub);
  await tx
    .update(writeOffRequests)
    .set({
      status,
      decidedByUserId: c.sub,
      decidedByMembershipId: c.mid,
      decidedByName: byName,
      decidedAt: new Date(),
      decisionNote: note,
      ownApproval: status === 'approved' && request.askedByUserId === c.sub,
    })
    .where(eq(writeOffRequests.id, request.id));
  return byName;
}

export const refuseRequest = (
  tx: Tx,
  c: AccessClaims,
  request: Request,
  status: 'rejected' | 'withdrawn',
  note: string | null,
) => decide(tx, c, request, status, note);

/** The yes: the write-off and its entry, dated today. The caller holds the request and its account. */
export async function agree(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  request: Request,
  customerId: string,
): Promise<void> {
  const { businessId, amountMinor, id } = request;
  await assertNotOwn(tx, customerId, [c.sub], 'writes off');
  const person = (await peopleOf(tx, [customerId])).get(customerId)!;
  if (request.askedByUserId === c.sub && !(await isAlone(tx, c.sub, businessId, person.userId)))
    throw forbidden(
      'You asked for this write-off yourself: somebody else who may write off debts has to agree',
      'OWN_REQUEST',
    );
  // The guest may have paid since it was asked.
  const owedMinor = (await loadAccounts(tx, businessId, [customerId])).get(customerId)?.owedMinor;
  checkDebtPayment(amountMinor, owedMinor ?? 0, person.name);
  const byName = await decide(tx, c, request, 'approved');
  const today = await businessDay(tx, businessId);
  await tx.insert(guestCreditEntries).values({
    id,
    orgId: request.orgId,
    businessId,
    customerId,
    kind: 'write_off',
    entryDate: today,
    amountMinor,
    reason: request.reason,
    byName,
  });
  const code = await ledger.accountsByCode(tx, businessId);
  await ledger.postInTx(
    tx,
    guestCreditWriteOffEntry({
      orgId: request.orgId,
      businessId,
      // Of the business: the bills behind it may be of several locations.
      locationId: null,
      entryDate: today,
      currency: await currencyOf(tx, businessId),
      id,
      amountMinor,
      owedAccountId: code(owedCode({ membershipId: person.userId })),
      expenseAccountId: code('6600'),
    }),
  );
}

/**
 * Ask to give up a debt of an account the caller holds. With `own` the only person who may write off debts asks and agrees
 * at once.
 */
export async function giveUp(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  customer: { id: string; businessId: string; name: string },
  account: Account,
  b: WriteOffInput,
): Promise<z.infer<typeof writeOffAnswerSchema>> {
  if (b.own) {
    if (!c.perms.includes('customers:write_off'))
      throw forbidden('Only an owner can write off a debt', 'MISSING_PERMISSION');
    assertBusinessWide(c, customer.businessId);
  }
  const { request, isNew } = await askWriteOff(tx, c, customer, account.owedMinor, b);
  if (!b.own || !isNew) return { id: request.id, status: request.status };
  if (!(await isAlone(tx, c.sub, customer.businessId, account.staff?.userId)))
    throw forbidden(
      'Somebody else may write off debts too: ask, and they agree',
      'SECOND_PERSON_NEEDED',
    );
  await agree(tx, ledger, c, request, customer.id);
  return { id: request.id, status: 'approved' };
}

/** Every write-off on its day in the books, its undoing on its own, against account 6600. */
export async function loadWriteOffRegister(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  from: string,
  to: string,
): Promise<WriteOffRegister> {
  const { rows: found } = await tx.execute<{
    id: string;
    undo: boolean;
    day: string;
    written_off_on: string;
    customer_id: string;
    amount: string;
    reason: string | null;
    by_name: string;
    created_at: string;
    undone_at: string | null;
    undone_by_name: string | null;
    undone_reason: string | null;
    asked_by_name: string | null;
    asked_at: string | null;
    decided_at: string | null;
    own_approval: boolean | null;
    entry_id: string;
    entry_no: string;
  }>(sql`
    select g.id, e.reverses_entry_id is not null as undo, e.entry_date::text as day,
      g.entry_date::text as written_off_on, g.customer_id, g.amount_minor as amount, g.reason, g.by_name,
      g.created_at::text, g.undone_at::text, g.undone_by_name, g.undone_reason, r.asked_by_name,
      r.asked_at::text, r.decided_at::text, r.own_approval, e.id as entry_id, e.entry_no
    from guest_credit_entries g
    join journal_entries e on e.business_id = g.business_id and e.source_type = 'guest_credit_write_off'
      and e.source_id = g.id::text
    left join write_off_requests r on r.id = g.id
    where g.business_id = ${businessId} and g.kind = 'write_off' and e.entry_date between ${from}::date and ${to}::date
    order by e.entry_date desc, e.entry_no desc`);
  const people = await peopleOf(
    tx,
    found.map((r) => r.customer_id),
  );
  const iso = (at: string) => new Date(at).toISOString();
  const rows = found.map((r): WriteOffRow => {
    const who = people.get(r.customer_id)!;
    return {
      writeOffId: r.id,
      undo: r.undo,
      day: r.day,
      writtenOffOn: r.written_off_on,
      customerId: who.erased ? null : who.id,
      customerName: who.name,
      staff: who.userId !== null,
      amountMinor: r.undo ? -Number(r.amount) : Number(r.amount),
      reason: r.reason ?? '',
      // From before two people were needed: whoever wrote it off, alone.
      asked: { name: r.asked_by_name ?? r.by_name, at: iso(r.asked_at ?? r.created_at) },
      agreed: r.decided_at
        ? { name: r.by_name, at: iso(r.decided_at), ownApproval: r.own_approval === true }
        : null,
      undone: r.undone_at
        ? { name: r.undone_by_name ?? '', at: iso(r.undone_at), reason: r.undone_reason ?? '' }
        : null,
      entryId: r.entry_id,
      entryNo: Number(r.entry_no),
    };
  });
  const totals = writeOffTotals(rows);
  const { rows: typed } = await tx.execute<{ net: string }>(sql`
    select coalesce(sum(l.debit_minor - l.credit_minor), 0) as net
    from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where a.business_id = ${businessId} and a.code = '6600' and e.source_type <> 'guest_credit_write_off'
      and e.entry_date between ${from}::date and ${to}::date`);
  const typedMinor = Number(typed[0]!.net);
  const balanceMinor =
    (await balanceOf(tx, businessId, '6600', undefined, to)) -
    (await balanceOf(tx, businessId, '6600', undefined, addDays(from, -1)));
  // By the business's day, worked out here: the range asked of the database is a day wider on both sides.
  const dayOf = await dayOfBusiness(tx, businessId);
  const closed = (
    await requestsWhere(
      tx,
      c,
      businessId,
      and(
        inArray(writeOffRequests.status, ['rejected', 'withdrawn']),
        gte(writeOffRequests.decidedAt, new Date(`${addDays(from, -2)}T00:00:00Z`)),
        lt(writeOffRequests.decidedAt, new Date(`${addDays(to, 3)}T00:00:00Z`)),
      ),
    )
  ).filter((r) => {
    const day = dayOf(new Date(r.decidedAt!));
    return day >= from && day <= to;
  });
  return {
    businessId,
    from,
    to,
    rows,
    totals,
    waiting: await requestsWhere(tx, c, businessId, eq(writeOffRequests.status, 'waiting')),
    closed,
    alone: await mayAgreeAlone(tx, c, businessId),
    account: await namedAccount(tx, businessId, '6600'),
    owedOn: await namedAccount(tx, businessId, '1050'),
    staffOwedOn: await namedAccount(tx, businessId, '1060'),
    books: {
      registerMinor: totals.costMinor,
      typedMinor,
      balanceMinor,
      matches: totals.costMinor + typedMinor === balanceMinor,
    },
    notInSync: (await relaysBehind(tx, businessId)).map((r) => r.name),
  };
}
