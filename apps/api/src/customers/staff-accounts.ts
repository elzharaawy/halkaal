import { schema } from '@tably/db/pg';
import { formatMinor, STAFF_CREDIT_RELAY_VERSION, type StaffCreditChange } from '@tably/domain';
import type { StaffCredit, StaffCreditSettings, WageDeduction } from '@tably/domain';
import { guestCreditPaymentEntry } from '@tably/ledger';
import { checkDebtPayment, ownCredit } from '@tably/pos-core';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { notFound } from '../errors';
import { balanceOf, nameOf } from '../finance/bank';
import { namedAccount } from '../finance/payables';
import type { LedgerService } from '../ledger/ledger-service';
import { relayAges } from '../relay/older';
import {
  assertNotOwn,
  businessDay,
  creditAgainstBooks,
  creditSettings,
  loadAccounts,
  lockCustomers,
  owedCode,
  summaryOf,
  type Account,
} from './accounts';
import { accountOf, currencyOf, sentBefore, type Desk } from './desk';

/*
 * Staff credit in HQ (docs/phase-9-plan.md §9): who has an account, its limit and holds, and what the payroll provider took
 * off wages for it. Every change is written down in `staff_credit_changes`; nobody changes their own.
 */

const {
  accounts,
  businesses,
  customers,
  guestAccounts,
  guestCreditEntries,
  locations,
  payRunLines,
  payRuns,
  staffCreditChanges,
} = schema;
type ChangeRow = typeof staffCreditChanges.$inferSelect;

const settingsOf = (s: Awaited<ReturnType<typeof creditSettings>>): StaffCreditSettings => ({
  enabled: s.staffEnabled,
  limitMinor: s.staffLimitMinor,
  dueDays: s.staffDueDays,
});

/** The business has an account 1060 of its own, for something else. */
export async function accountTaken(tx: Tx, businessId: string): Promise<boolean> {
  const [row] = await tx
    .select({ isSystem: accounts.isSystem })
    .from(accounts)
    .where(and(eq(accounts.businessId, businessId), eq(accounts.code, '1060')));
  return !row?.isSystem;
}

async function writeChange(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  change: Pick<ChangeRow, 'kind' | 'before' | 'after'> & { customerId?: string },
) {
  await tx.insert(staffCreditChanges).values({
    ...change,
    orgId: c.org,
    businessId,
    byMembershipId: c.mid,
    byName: await nameOf(tx, c.sub),
  });
}

interface Terms {
  limitMinor: number;
  dueDays: number;
}
const days = (n: number) => (n === 0 ? 'the same day' : `after ${n} day${n === 1 ? '' : 's'}`);
function termsChanged(before: Terms, after: Terms): string[] {
  return [
    ...(before.limitMinor === after.limitMinor
      ? []
      : [`limit ${formatMinor(before.limitMinor)} → ${formatMinor(after.limitMinor)}`]),
    ...(before.dueDays === after.dueDays
      ? []
      : [`due ${days(before.dueDays)} → ${days(after.dueDays)}`]),
  ];
}
const sentence = (parts: readonly string[]) => {
  const s = parts.join(', ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** A change in words. */
function wordsOf(row: ChangeRow): string {
  if (row.kind === 'opened') {
    const a = row.after as Terms;
    return `Opened: limit ${formatMinor(a.limitMinor)}, due ${days(a.dueDays)}`;
  }
  if (row.kind === 'hold') return `On hold: ${(row.after as { reason: string }).reason}`;
  if (row.kind === 'release') return 'Taken off hold';
  if (row.kind === 'limit') return sentence(termsChanged(row.before as Terms, row.after as Terms));
  const before = row.before as StaffCreditSettings;
  const after = row.after as StaffCreditSettings;
  const terms = termsChanged(before, after);
  return sentence([
    ...(before.enabled === after.enabled ? [] : [after.enabled ? 'turned on' : 'turned off']),
    ...(terms.length ? [`new accounts: ${terms.join(', ')}`] : []),
  ]);
}

/** Changes of the settings (`null`) or of one account, newest first. */
export async function staffChanges(
  tx: Tx,
  businessId: string,
  customerId: string | null,
): Promise<StaffCreditChange[]> {
  const rows = await tx
    .select()
    .from(staffCreditChanges)
    .where(
      and(
        eq(staffCreditChanges.businessId, businessId),
        customerId
          ? eq(staffCreditChanges.customerId, customerId)
          : isNull(staffCreditChanges.customerId),
      ),
    )
    .orderBy(desc(staffCreditChanges.createdAt), desc(staffCreditChanges.id));
  return rows.map((r) => ({
    at: r.createdAt.toISOString(),
    byName: r.byName,
    what: wordsOf(r),
  }));
}

export async function saveStaffSettings(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  after: StaffCreditSettings,
): Promise<StaffCreditSettings> {
  await tx.select().from(businesses).where(eq(businesses.id, businessId)).for('update');
  const before = settingsOf(await creditSettings(tx, businessId));
  if (after.enabled && !before.enabled && (await accountTaken(tx, businessId)))
    throw conflict(
      'Your chart of accounts uses 1060 for something else, so staff credit cannot be turned on for this business',
      'ACCOUNT_TAKEN',
    );
  if (
    before.enabled !== after.enabled ||
    before.limitMinor !== after.limitMinor ||
    before.dueDays !== after.dueDays
  ) {
    await tx
      .update(businesses)
      .set({
        staffCreditEnabled: after.enabled,
        staffCreditLimitMinor: after.limitMinor,
        staffCreditDueDays: after.dueDays,
      })
      .where(eq(businesses.id, businessId));
    await writeChange(tx, c, businessId, { kind: 'settings', before, after });
  }
  return after;
}

interface Person extends Record<string, unknown> {
  membership_id: string;
  user_id: string;
  name: string;
  role_name: string;
}
/** Everybody who works for this business now, once each: by the membership that reaches furthest. */
async function staffOf(tx: Tx, businessId: string): Promise<Person[]> {
  const { rows } = await tx.execute<Person>(sql`
    select * from (
      select distinct on (m.user_id) m.id as membership_id, m.user_id, u.display_name as name, r.name as role_name
      from memberships m join users u on u.id = m.user_id join roles r on r.id = m.role_id
      where m.is_active and u.is_active and (m.business_id is null or m.business_id = ${businessId})
      order by m.user_id, m.location_id nulls first, m.business_id nulls first, m.created_at, m.id
    ) p order by name, membership_id`);
  return rows;
}

export async function openStaffAccount(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: { membershipId: string } & Terms,
): Promise<{ id: string }> {
  // Twice at once: the second one waits here and finds the first.
  await lockCustomers(tx, businessId);
  if (!(await creditSettings(tx, businessId)).staffEnabled)
    throw conflict('Turn staff credit on first', 'STAFF_CREDIT_OFF');
  const { rows } = await tx.execute<{ user_id: string; name: string }>(sql`
    select m.user_id, u.display_name as name from memberships m join users u on u.id = m.user_id
    where m.id = ${b.membershipId} and m.is_active and u.is_active
      and (m.business_id is null or m.business_id = ${businessId})`);
  const person = rows[0];
  if (!person) throw notFound('Nobody of that name works here');
  if (person.user_id === c.sub) throw ownCredit('opens');
  for (const a of (await loadAccounts(tx, businessId, undefined, 'staff')).values())
    if (a.staff!.userId === person.user_id)
      throw conflict(`${person.name} already has an account`, 'ACCOUNT_EXISTS');
  const byName = await nameOf(tx, c.sub);
  const [row] = await tx
    .insert(customers)
    .values({
      orgId: c.org,
      businessId,
      membershipId: b.membershipId,
      name: person.name,
      consentOn: await businessDay(tx, businessId),
      addedByName: byName,
    })
    .returning({ id: customers.id });
  const terms = { limitMinor: b.limitMinor, dueDays: b.dueDays };
  await tx.insert(guestAccounts).values({
    ...terms,
    customerId: row!.id,
    orgId: c.org,
    businessId,
    openedByName: byName,
  });
  await writeChange(tx, c, businessId, {
    kind: 'opened',
    customerId: row!.id,
    before: null,
    after: terms,
  });
  return row!;
}

export async function changeTerms(tx: Tx, desk: Desk, id: string, after: Terms) {
  const { customer, account } = await accountOf(tx, desk, id);
  await assertNotOwn(tx, id, [desk.c.sub], 'changes the limit of');
  const before = { limitMinor: account.limitMinor, dueDays: account.dueDays };
  if (before.limitMinor !== after.limitMinor || before.dueDays !== after.dueDays) {
    await tx.update(guestAccounts).set(after).where(eq(guestAccounts.customerId, id));
    await writeChange(tx, desk.c, customer.businessId, {
      kind: 'limit',
      customerId: id,
      before,
      after,
    });
  }
  return { id };
}

/** Beside the hold itself, who did it and why stays. */
export const writeHold = (
  tx: Tx,
  c: AccessClaims,
  held: { customer: { id: string; businessId: string }; account: Account },
  reason: string | null,
) =>
  // Off an account that was not on hold: nothing happened.
  reason || held.account.held
    ? writeChange(tx, c, held.customer.businessId, {
        kind: reason ? 'hold' : 'release',
        customerId: held.customer.id,
        before: held.account.held ? { reason: held.account.held.reason } : null,
        after: { reason },
      })
    : Promise.resolve();

// ─── from wages ──────────────────────────────────────────────────────────────

/**
 * What the payroll provider took off this person's pay, by posted pay run, newest first, and how much of it was not booked
 * against their debt yet. `payRunId`: only that one.
 */
export async function wageDeductions(
  tx: Tx,
  customerId: string,
  payRunId?: string,
): Promise<WageDeduction[]> {
  const { rows } = await tx.execute<{
    id: string;
    starts_on: string;
    ends_on: string;
    pay_date: string;
    taken: string;
    used: string;
  }>(sql`
    select r.id, p.starts_on::text, p.ends_on::text, p.pay_date::text, sum(x.deductions_minor) as taken,
      coalesce((select sum(g.amount_minor) from guest_credit_entries g
        where g.pay_run_id = r.id and g.customer_id = ${customerId} and g.undone_at is null), 0) as used
    from customers c
    join memberships m on m.id = c.membership_id
    join memberships all_of on all_of.user_id = m.user_id
    join pay_runs r on r.business_id = c.business_id and r.status = 'posted'
    join pay_periods p on p.id = r.pay_period_id
    join lateral (select i.id from pay_run_imports i where i.pay_run_id = r.id
      order by i.created_at desc limit 1) latest on true
    join pay_run_results x on x.import_id = latest.id and x.membership_id = all_of.id
    where c.id = ${customerId} ${payRunId ? sql`and r.id = ${payRunId}` : sql``}
    group by r.id, p.id having sum(x.deductions_minor) > 0
    order by p.pay_date desc, r.id limit 12`);
  return rows.map((r) => ({
    payRunId: r.id,
    from: r.starts_on,
    to: r.ends_on,
    paidOn: r.pay_date,
    takenOffMinor: Number(r.taken),
    leftMinor: Number(r.taken) - Number(r.used),
  }));
}

/** Where the person's pay was posted; a location is needed for the record, not for the balance. */
async function payPlace(tx: Tx, businessId: string, payRunId: string, customerId: string) {
  const { rows } = await tx.execute<{ location_id: string }>(sql`
    select l.location_id from ${payRunLines} l
    join memberships m on m.id = l.membership_id
    join memberships n on n.user_id = m.user_id join customers c on c.membership_id = n.id
    where l.pay_run_id = ${payRunId} and c.id = ${customerId}
    order by l.regular_seconds + l.overtime_seconds desc, l.location_id limit 1`);
  if (rows[0]) return rows[0].location_id;
  const [place] = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.businessId, businessId))
    .orderBy(sql`${locations.kind} = 'head_office' desc`, asc(locations.name), asc(locations.id))
    .limit(1);
  return place!.id;
}

/**
 * The payroll provider took it off their pay already: the deductions it made us owe (2420) pay their debt. Never more than
 * a posted run's results say, and never the same money twice. Dated the day they were paid.
 */
export async function repayFromWages(
  tx: Tx,
  ledger: LedgerService,
  desk: Desk,
  id: string,
  b: { id: string; amountMinor: number; payRunId: string },
): Promise<{ id: string }> {
  const { c } = desk;
  const { customer, account } = await accountOf(tx, desk, id);
  const { businessId } = customer;
  await assertNotOwn(tx, id, [c.sub], 'takes a payment for');
  const before = await sentBefore(tx, b.id, id, 'payment', b.amountMinor);
  if (before) {
    if (before.payRunId !== b.payRunId)
      throw conflict('That id belongs to another record', 'ID_TAKEN');
    return { id: before.id };
  }
  // Held: it cannot be reversed under this, nor its deductions used by another repayment.
  const [run] = await tx.select().from(payRuns).where(eq(payRuns.id, b.payRunId)).for('update');
  if (!run || run.businessId !== businessId) throw notFound('Pay run not found');
  if (run.status !== 'posted')
    throw conflict(
      'Only a posted pay run that was not reversed has taken anything off their pay',
      'NOT_POSTED',
    );
  const [taken] = await wageDeductions(tx, id, run.id);
  const left = taken?.leftMinor ?? 0;
  if (b.amountMinor > left)
    throw conflict(
      taken
        ? `The results of this pay run took ${formatMinor(taken.takenOffMinor)} off their pay, and ${formatMinor(left)} of it is not booked yet`
        : 'The results of this pay run took nothing off their pay',
      'MORE_THAN_TAKEN_OFF',
    );
  checkDebtPayment(b.amountMinor, account.owedMinor, customer.name);
  const locationId = await payPlace(tx, businessId, run.id, id);
  await tx.insert(guestCreditEntries).values({
    id: b.id,
    orgId: c.org,
    businessId,
    customerId: id,
    kind: 'payment',
    entryDate: taken!.paidOn,
    method: 'wages',
    payRunId: run.id,
    locationId,
    amountMinor: b.amountMinor,
    byName: await nameOf(tx, c.sub),
  });
  const code = await ledger.accountsByCode(tx, businessId);
  await ledger.postInTx(
    tx,
    guestCreditPaymentEntry({
      orgId: c.org,
      businessId,
      locationId,
      entryDate: taken!.paidOn,
      currency: await currencyOf(tx, businessId),
      id: b.id,
      amountMinor: b.amountMinor,
      owedAccountId: code(owedCode(customer)),
      paidIntoAccountId: code('2420'),
    }),
    // Nobody chose the day: when its month is locked by now, it counts from the first open one.
    { late: true },
  );
  return { id: b.id };
}

/** Somebody's debt was paid from this pay run, so it cannot be reversed. */
export async function assertNotRepaidFrom(tx: Tx, payRunId: string): Promise<void> {
  const [row] = await tx
    .select({ name: customers.name, amountMinor: guestCreditEntries.amountMinor })
    .from(guestCreditEntries)
    .innerJoin(customers, eq(customers.id, guestCreditEntries.customerId))
    .where(and(eq(guestCreditEntries.payRunId, payRunId), isNull(guestCreditEntries.undoneAt)))
    .limit(1);
  if (row)
    throw conflict(
      `${row.name} paid back ${formatMinor(row.amountMinor)} of staff credit from this pay run: undo that repayment first`,
      'REPAID_FROM_WAGES',
    );
}

// ─── the page ────────────────────────────────────────────────────────────────

/** A row of the list, or the head of one person's page. */
export function staffRow(
  a: Account,
  person: { name: string; roleName: string },
  readerUserId: string,
  works: boolean,
) {
  return {
    ...summaryOf(a),
    id: a.customerId,
    name: person.name,
    roleName: person.roleName,
    left: !works,
    own: a.staff!.userId === readerUserId,
    lateMinor: a.aging.lateMinor + a.aging.veryLateMinor,
    lastPaymentOn: a.lastPaymentOn,
  };
}

/** Name and role of everybody with an account, also of those who left. */
export async function accountPeople(tx: Tx, businessId: string) {
  const { rows } = await tx.execute<{ id: string; name: string; role_name: string }>(sql`
    select c.id, c.name, r.name as role_name from customers c
    join memberships m on m.id = c.membership_id join roles r on r.id = m.role_id
    where c.business_id = ${businessId} order by c.name, c.id`);
  const working = await staffOf(tx, businessId);
  const byUser = new Set(working.map((p) => p.user_id));
  return {
    working,
    worksHere: (a: Account) => byUser.has(a.staff!.userId),
    of: new Map(rows.map((r) => [r.id, { name: r.name, roleName: r.role_name }])),
  };
}

export async function loadStaffCredit(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
): Promise<StaffCredit> {
  const settings = await creditSettings(tx, businessId);
  const today = await businessDay(tx, businessId);
  const found = await loadAccounts(tx, businessId, undefined, 'staff');
  const people = await accountPeople(tx, businessId);
  const list = [...people.of].flatMap(([id, person]) => {
    const a = found.get(id);
    return a ? [{ a, row: staffRow(a, person, c.sub, people.worksHere(a)) }] : [];
  });
  const month = `${today.slice(0, 7)}-01`;
  const { rows: paid } = await tx.execute<{ total: string; wages: string }>(sql`
    select coalesce(sum(g.amount_minor), 0) as total,
      coalesce(sum(g.amount_minor) filter (where g.method = 'wages'), 0) as wages
    from guest_credit_entries g join customers c on c.id = g.customer_id and c.membership_id is not null
    where g.business_id = ${businessId} and g.kind = 'payment' and g.undone_at is null and g.entry_date >= ${month}::date`);
  const { owedMinor, ...books } = creditAgainstBooks(
    found.values(),
    await balanceOf(tx, businessId, '1060'),
  );
  const taken = await accountTaken(tx, businessId);
  const venues = await tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.businessId, businessId), eq(locations.kind, 'venue')))
    .orderBy(asc(locations.name));
  const relays = await relayAges(
    tx,
    venues.map((v) => v.id),
    STAFF_CREDIT_RELAY_VERSION,
  );
  const have = new Set([...found.values()].map((a) => a.staff!.userId));
  return {
    businessId,
    today,
    settings: settingsOf(settings),
    accountTaken: taken,
    tiles: {
      owedMinor,
      peopleOwing: list.filter(({ a }) => a.owedMinor > 0).length,
      lateMinor: list.reduce((n, { row }) => n + row.lateMinor, 0),
      paidThisMonthMinor: Number(paid[0]!.total),
      wagesThisMonthMinor: Number(paid[0]!.wages),
    },
    owedOn: await namedAccount(tx, businessId, '1060'),
    ...books,
    // Somebody else's account 1060 is nothing to compare with.
    matchesBooks: taken || books.matchesBooks,
    rows: list
      .map(({ row }) => row)
      .sort((a, b) => b.owedMinor - a.owedMinor || a.name.localeCompare(b.name)),
    people: people.working
      .filter((p) => !have.has(p.user_id) && p.user_id !== c.sub)
      .map((p) => ({ membershipId: p.membership_id, name: p.name, roleName: p.role_name })),
    changes: await staffChanges(tx, businessId, null),
    oldRelay: venues.filter((v) => relays.get(v.id)?.older).map((v) => v.name),
  };
}
