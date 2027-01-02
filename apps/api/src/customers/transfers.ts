import { schema } from '@tably/db/pg';
import {
  addDays,
  formatMinor,
  transferTotals,
  type CreditTransfer,
  type CreditTransferInput,
  type TransferRegister,
  type TransferRow,
} from '@tably/domain';
import { creditTransferEntry } from '@tably/ledger';
import { and, desc, eq, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { namedAccount } from '../finance/payables';
import type { LedgerService } from '../ledger/ledger-service';
import { relaysBehind } from '../relay/behind';
import {
  assertNotOwn,
  businessDay,
  dayOfBusiness,
  holderIn,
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
import type { CustomerDb } from './merge';

/*
 * Moving a debt from one customer to another, or between two staff (docs/phase-9-plan.md §9). A request posts nothing. The
 * yes of another person, who is no party to it either, posts one entry with both lines on the account the debt is on.
 * Whoever changes one holds the customers of the business, then both accounts by id, then the request.
 */

const { creditTransfers } = schema;
type Transfer = typeof creditTransfers.$inferSelect;

/** What is owed on closed bills: one still open is not in the books, so nothing of it can move. */
const closedDebt = (a: Account | undefined) => (a ? a.owedMinor - a.onOpenBillsMinor : 0);

/** Both accounts, held in the order of their ids, as two people look at them now. */
async function holdBoth(tx: Tx, businessId: string, fromId: string, toId: string) {
  for (const id of [fromId, toId].sort()) await lockAccount(tx, id);
  const accounts = await loadAccounts(tx, businessId, [fromId, toId]);
  return { from: accounts.get(fromId), to: accounts.get(toId) };
}

/** Never more than is owed, and only to somebody whose account takes something new. */
function checkMove(
  amountMinor: number,
  from: { name: string; account: Account | undefined },
  to: { name: string; account: Account | undefined },
): void {
  const owed = closedDebt(from.account);
  if (amountMinor > owed)
    throw conflict(
      owed > 0
        ? `${from.name} owes ${formatMinor(owed)} on closed bills, not more`
        : `${from.name} owes nothing on closed bills`,
      'MORE_THAN_OWED',
    );
  if (!to.account) throw conflict(`${to.name} has no account: open one first`, 'NO_CREDIT_ACCOUNT');
  if (to.account.staff?.state === 'left')
    throw conflict(`${to.name} no longer works here: nothing goes on their account`, 'STAFF_LEFT');
  if (to.account.staff?.state === 'off')
    throw conflict('Staff credit is off: nothing goes on a staff account', 'STAFF_CREDIT_OFF');
}

export async function askTransfer(
  tx: Tx,
  c: AccessClaims,
  from: Pick<CustomerDb, 'id' | 'businessId' | 'name' | 'membershipId'>,
  b: CreditTransferInput,
): Promise<Transfer> {
  const { businessId } = from;
  await lockCustomers(tx, businessId);
  const to = await holderIn(tx, businessId, await keptId(tx, b.toId));
  if (to.id === from.id)
    throw new AppError(400, 'SAME_CUSTOMER', 'Choose somebody else, not the same account');
  if ((to.membershipId === null) !== (from.membershipId === null))
    throw new AppError(
      400,
      'OTHER_KIND',
      'A debt moves between two customers or between two staff, never from one to the other',
    );
  for (const id of [from.id, to.id]) await assertNotOwn(tx, id, [c.sub], 'moves a debt of');
  const held = await holdBoth(tx, businessId, from.id, to.id);
  const [before] = await tx.select().from(creditTransfers).where(eq(creditTransfers.id, b.id));
  if (before) {
    if (
      before.askedByUserId !== c.sub ||
      before.amountMinor !== b.amountMinor ||
      (await keptId(tx, before.fromCustomerId)) !== from.id ||
      (await keptId(tx, before.toCustomerId)) !== to.id
    )
      throw conflict('That id belongs to another record', 'ID_TAKEN');
    return before;
  }
  const [waiting] = await tx
    .select()
    .from(creditTransfers)
    .where(
      and(
        inArray(creditTransfers.fromCustomerId, await idsOf(tx, from.id)),
        eq(creditTransfers.status, 'waiting'),
      ),
    );
  if (waiting)
    throw conflict(
      `${waiting.askedByName} already asked to move a debt of ${from.name}: it waits for an answer`,
      'ALREADY_WAITING',
    );
  checkMove(b.amountMinor, { ...from, account: held.from }, { ...to, account: held.to });
  const [row] = await tx
    .insert(creditTransfers)
    .values({
      id: b.id,
      orgId: c.org,
      businessId,
      fromCustomerId: from.id,
      toCustomerId: to.id,
      amountMinor: b.amountMinor,
      reason: b.reason,
      askedByUserId: c.sub,
      askedByMembershipId: c.mid,
      askedByName: await nameOf(tx, c.sub),
    })
    .returning();
  return row!;
}

/** The transfer with its two people and accounts, all held. `fromId` and `toId` are the customers kept after a merge. */
export async function holdTransfer(tx: Tx, id: string) {
  const read = async (lock: boolean) => {
    const query = tx.select().from(creditTransfers).where(eq(creditTransfers.id, id));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('Transfer not found');
    return row;
  };
  const { businessId, fromCustomerId, toCustomerId } = await read(false);
  await lockCustomers(tx, businessId);
  const fromId = await keptId(tx, fromCustomerId);
  const toId = await keptId(tx, toCustomerId);
  const held = await holdBoth(tx, businessId, fromId, toId);
  return { transfer: await read(true), fromId, toId, held };
}
type Held = Awaited<ReturnType<typeof holdTransfer>>;

const assertWaiting = (t: Transfer) => {
  if (t.status !== 'waiting')
    throw conflict(`${t.decidedByName} already answered this request`, 'ALREADY_DECIDED');
};

/** Neither of the two people decides about it. */
async function assertNoParty(tx: Tx, c: AccessClaims, h: Held) {
  for (const id of [h.fromId, h.toId]) await assertNotOwn(tx, id, [c.sub], 'decides about');
}

const decision = async (
  tx: Tx,
  c: AccessClaims,
  t: Transfer,
  set: Partial<typeof creditTransfers.$inferInsert> & {
    status: 'approved' | 'rejected' | 'withdrawn';
  },
) =>
  tx
    .update(creditTransfers)
    .set({
      decidedByUserId: c.sub,
      decidedByMembershipId: c.mid,
      decidedByName: await nameOf(tx, c.sub),
      decidedAt: new Date(),
      ...set,
    })
    .where(eq(creditTransfers.id, t.id));

const merged = () =>
  conflict(
    'The two were merged into one customer since: there is nothing to move',
    'SAME_CUSTOMER',
  );

/** The yes: one entry, both lines on the same account, dated today. */
export async function agreeTransfer(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  h: Held,
): Promise<void> {
  const { transfer: t, fromId, toId, held } = h;
  assertWaiting(t);
  if (t.askedByUserId === c.sub)
    throw forbidden(
      'You asked for this yourself: somebody else who may move debts has to agree',
      'OWN_REQUEST',
    );
  await assertNoParty(tx, c, h);
  if (fromId === toId) throw merged();
  const from = await holderIn(tx, t.businessId, fromId);
  const to = await holderIn(tx, t.businessId, toId);
  // Paid, refunded or moved since it was asked.
  checkMove(t.amountMinor, { ...from, account: held.from }, { ...to, account: held.to });
  const today = await businessDay(tx, t.businessId);
  // It stays as old as the oldest bill it was moved from, so moving a debt never makes it young.
  const dueOn = held.from!.bills.find((b) => b.leftMinor > 0 && !b.billOpen)?.dueOn ?? today;
  await decision(tx, c, t, { status: 'approved', entryDate: today, dueOn });
  const code = await ledger.accountsByCode(tx, t.businessId);
  await ledger.postInTx(
    tx,
    creditTransferEntry({
      orgId: t.orgId,
      businessId: t.businessId,
      // Of the business: the bills behind it may be of several locations.
      locationId: null,
      entryDate: today,
      currency: await currencyOf(tx, t.businessId),
      id: t.id,
      amountMinor: t.amountMinor,
      owedAccountId: code(owedCode(from)),
    }),
  );
}

export async function rejectTransfer(tx: Tx, c: AccessClaims, h: Held, reason: string) {
  assertWaiting(h.transfer);
  await assertNoParty(tx, c, h);
  await decision(tx, c, h.transfer, { status: 'rejected', decisionNote: reason });
}

export async function withdrawTransfer(tx: Tx, c: AccessClaims, h: Held) {
  assertWaiting(h.transfer);
  if (h.transfer.askedByUserId !== c.sub)
    throw forbidden(
      `${h.transfer.askedByName} asked for this: only they can take it back`,
      'NOT_YOUR_REQUEST',
    );
  await decision(tx, c, h.transfer, { status: 'withdrawn' });
}

/** A customer is being deleted: what waits for them is taken back. The caller holds the customers and the account. */
export async function dropTransfersOf(tx: Tx, c: AccessClaims, ids: readonly string[]) {
  const rows = await tx
    .select()
    .from(creditTransfers)
    .where(
      and(
        eq(creditTransfers.status, 'waiting'),
        or(
          inArray(creditTransfers.fromCustomerId, [...ids]),
          inArray(creditTransfers.toCustomerId, [...ids]),
        ),
      ),
    )
    .for('update');
  for (const t of rows)
    await decision(tx, c, t, { status: 'withdrawn', decisionNote: 'The customer was deleted' });
}

/** Moved by mistake: the opposite entry, unless whoever has it now has paid it. */
export async function undoTransfer(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  h: Held,
  reason: string,
): Promise<void> {
  const { transfer: t, fromId, toId, held } = h;
  if (t.status !== 'approved')
    throw conflict('Only a debt that was moved can be moved back', 'NOT_MOVED');
  if (t.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
  await assertNoParty(tx, c, h);
  if (fromId === toId) throw merged();
  // Somebody deleted on request owes nothing, and nothing may make them owe again.
  await holderIn(tx, t.businessId, fromId);
  const to = await holderIn(tx, t.businessId, toId);
  if (closedDebt(held.to) < t.amountMinor)
    throw conflict(
      `${to.name} owes less than ${formatMinor(t.amountMinor)} by now, so part of it is paid: move back what is left as a new transfer`,
      'ALREADY_PAID',
    );
  const today = await businessDay(tx, t.businessId);
  await ledger.reverseSource(
    tx,
    t.businessId,
    { type: 'credit_transfer', id: t.id },
    today > t.entryDate! ? today : t.entryDate!,
    `Undone transfer of a debt: ${reason}`,
  );
  await tx
    .update(creditTransfers)
    .set({
      undoneAt: new Date(),
      undoneByMembershipId: c.mid,
      undoneByName: await nameOf(tx, c.sub),
      undoneReason: reason,
    })
    .where(eq(creditTransfers.id, t.id));
}

async function transfersWhere(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  where: SQL | undefined,
): Promise<CreditTransfer[]> {
  const rows = await tx
    .select()
    .from(creditTransfers)
    .where(and(eq(creditTransfers.businessId, businessId), where))
    .orderBy(desc(creditTransfers.askedAt), desc(creditTransfers.id));
  const people = await peopleOf(
    tx,
    rows.flatMap((r) => [r.fromCustomerId, r.toCustomerId]),
  );
  const accounts = await loadAccounts(tx, businessId, [
    ...new Set([...people.values()].map((p) => p.id)),
  ]);
  const party = (written: string) => {
    const p = people.get(written)!;
    const a = accounts.get(p.id);
    return {
      id: p.erased ? null : p.id,
      name: p.name,
      owedMinor: a?.owedMinor ?? 0,
      limitMinor: a?.limitMinor ?? 0,
    };
  };
  return rows.map((r) => ({
    id: r.id,
    staff: people.get(r.fromCustomerId)!.userId !== null,
    from: party(r.fromCustomerId),
    to: party(r.toCustomerId),
    amountMinor: r.amountMinor,
    reason: r.reason,
    status: r.status,
    askedByName: r.askedByName,
    askedAt: r.askedAt.toISOString(),
    mine: r.askedByUserId === c.sub,
    party: [r.fromCustomerId, r.toCustomerId].some((id) => people.get(id)!.userId === c.sub),
    decidedByName: r.decidedByName,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: r.decisionNote,
    entryDate: r.entryDate,
    dueOn: r.dueOn,
    undone: r.undoneAt
      ? {
          byName: r.undoneByName ?? '',
          at: r.undoneAt.toISOString(),
          reason: r.undoneReason ?? '',
        }
      : null,
  }));
}

/** To or from these customers (a kept one and the copies merged into them), newest first. */
export const transfersOf = (tx: Tx, c: AccessClaims, businessId: string, ids: readonly string[]) =>
  transfersWhere(
    tx,
    c,
    businessId,
    or(
      inArray(creditTransfers.fromCustomerId, [...ids]),
      inArray(creditTransfers.toCustomerId, [...ids]),
    ),
  );

/** Every transfer on its day in the books, its undoing on its own. */
export async function loadTransferRegister(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  from: string,
  to: string,
): Promise<TransferRegister> {
  const { rows: found } = await tx.execute<{
    id: string;
    undo: boolean;
    day: string;
    from_id: string;
    to_id: string;
    amount: string;
    reason: string;
    undone_reason: string | null;
    asked_by_name: string;
    decided_by_name: string;
    undone_by_name: string | null;
    undone: boolean;
    entry_id: string;
    entry_no: string;
    net: string;
  }>(sql`
    select t.id, e.reverses_entry_id is not null as undo, e.entry_date::text as day, t.from_customer_id as from_id,
      t.to_customer_id as to_id, t.amount_minor as amount, t.reason, t.undone_reason, t.asked_by_name,
      t.decided_by_name, t.undone_by_name, t.undone_at is not null as undone, e.id as entry_id, e.entry_no,
      (select max(abs(x.net)) from (select sum(l.debit_minor - l.credit_minor) as net from journal_lines l
        where l.entry_id = e.id group by l.account_id) x) as net
    from credit_transfers t
    join journal_entries e on e.business_id = t.business_id and e.source_type = 'credit_transfer'
      and e.source_id = t.id::text
    where t.business_id = ${businessId} and e.entry_date between ${from}::date and ${to}::date
    order by e.entry_date desc, e.entry_no desc`);
  const people = await peopleOf(
    tx,
    found.flatMap((r) => [r.from_id, r.to_id]),
  );
  const party = (written: string) => {
    const p = people.get(written)!;
    return { id: p.erased ? null : p.id, name: p.name };
  };
  const rows = found.map((r): TransferRow => ({
    transferId: r.id,
    undo: r.undo,
    day: r.day,
    staff: people.get(r.from_id)!.userId !== null,
    from: party(r.from_id),
    to: party(r.to_id),
    amountMinor: r.undo ? -Number(r.amount) : Number(r.amount),
    reason: r.undo ? (r.undone_reason ?? '') : r.reason,
    askedByName: r.asked_by_name,
    byName: r.undo ? (r.undone_by_name ?? '') : r.decided_by_name,
    undone: r.undone,
    entryId: r.entry_id,
    entryNo: Number(r.entry_no),
  }));
  // By the business's day, worked out here: the range asked of the database is a day wider on both sides.
  const dayOf = await dayOfBusiness(tx, businessId);
  const closed = (
    await transfersWhere(
      tx,
      c,
      businessId,
      and(
        inArray(creditTransfers.status, ['rejected', 'withdrawn']),
        gte(creditTransfers.decidedAt, new Date(`${addDays(from, -2)}T00:00:00Z`)),
        lt(creditTransfers.decidedAt, new Date(`${addDays(to, 3)}T00:00:00Z`)),
      ),
    )
  ).filter((r) => {
    const day = dayOf(new Date(r.decidedAt!));
    return day >= from && day <= to;
  });
  const accounts = [
    await namedAccount(tx, businessId, '1050'),
    await namedAccount(tx, businessId, '1060'),
  ];
  return {
    businessId,
    from,
    to,
    rows,
    totals: transferTotals(rows),
    waiting: await transfersWhere(tx, c, businessId, eq(creditTransfers.status, 'waiting')),
    closed,
    accounts: accounts.flatMap((a) => a ?? []),
    matches: found.every((r) => Number(r.net) === 0),
    notInSync: (await relaysBehind(tx, businessId)).map((r) => r.name),
  };
}
