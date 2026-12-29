import { schema } from '@tably/db/pg';
import {
  addDays,
  creditAging,
  creditHold,
  DELETED_CUSTOMER,
  invoiceNo,
  settleCredit,
  tradingDay,
  type CreditAging,
  type CreditBill,
  type CreditSummary,
  type PosCredit,
  type RelayCustomers,
} from '@tably/domain';
import { checkCredit, ownCredit, type CreditApprover } from '@tably/pos-core';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { sha256 } from '../auth/crypto';
import type { Tx } from '../db';
import { notFound } from '../errors';

/*
 * What guests and staff owe. Nothing is stored but the bills put on an account (`payments` of method `account`), the
 * refunds given back to it, typed invoices with their credit notes, `guest_credit_entries` (payments, write-offs and
 * credit paid back) and `credit_transfers`: the balance, what is left of each bill and whether the account is on hold are
 * worked out here, for HQ, the tills and the Relays alike.
 *
 * A staff account is a `customers` row with a `membership_id`: the same sums, on account 1060 instead of 1050. It is no
 * customer: whoever lists or names customers leaves it out.
 */

const { businesses, customers, guestAccounts, locations, memberships, users } = schema;

export interface AccountBill extends CreditBill {
  /** Null for a typed invoice or a debt moved here; `orderId` is then the invoice's or the transfer's id. */
  orderNumber: number | null;
  invoice: { id: string; number: string } | null;
  /** A debt moved here: from whom. */
  movedFrom: string | null;
  day: string;
  locationName: string;
  /** The bill is still open (part of it on the account): not in the books until it closes. */
  billOpen: boolean;
  approvedByName: string | null;
  leftMinor: number;
}

/** Whose staff account it is. */
export interface StaffHolder {
  membershipId: string;
  userId: string;
  /** Whether a bill may go on it: `off` = staff credit is off, `left` = they no longer work here. */
  state: 'open' | 'off' | 'left';
}

export interface Account extends CreditSummary {
  customerId: string;
  /** Null: a customer. */
  staff: StaffHolder | null;
  held: { at: Date; byName: string; reason: string } | null;
  openedAt: Date;
  openedByName: string;
  bills: AccountBill[];
  aging: CreditAging;
  lastPaymentOn: string | null;
  /** Payments, write-offs and debts moved away, less credit paid back. */
  paidMinor: number;
  /** Of what is owed: on bills not closed yet. */
  onOpenBillsMinor: number;
}

/** The day it was for the business at a moment: the latest trading day of its locations. */
export async function dayOfBusiness(tx: Tx, businessId: string): Promise<(at: Date) => string> {
  const rows = await tx
    .select({ timezone: locations.timezone, rollover: locations.dayRolloverHour })
    .from(locations)
    .where(eq(locations.businessId, businessId));
  return (at) =>
    rows
      .map((l) => tradingDay(at, l.timezone, l.rollover))
      .sort()
      .at(-1) ?? at.toISOString().slice(0, 10);
}

/** Today, for due dates and entries of the whole business. */
export const businessDay = async (tx: Tx, businessId: string): Promise<string> =>
  (await dayOfBusiness(tx, businessId))(new Date());

export async function creditSettings(tx: Tx, businessId: string) {
  const [biz] = await tx
    .select({
      limitMinor: businesses.creditLimitMinor,
      dueDays: businesses.creditDueDays,
      holdDays: businesses.creditHoldDays,
      staffEnabled: businesses.staffCreditEnabled,
      staffLimitMinor: businesses.staffCreditLimitMinor,
      staffDueDays: businesses.staffCreditDueDays,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  if (!biz) throw notFound('Business not found');
  return biz;
}

const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * Whose a record is, by the id it was written with: that customer, or the one kept after a merge. Payments never change,
 * and a Relay may still send bills for the old copy, so every reader asks here (or joins `merged_into_id`).
 */
export async function keptCustomers(tx: Tx, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { id: string; name: string }>();
  const { rows } = await tx.execute<{ was: string; id: string; name: string }>(sql`
    select c.id as was, coalesce(k.id, c.id) as id, coalesce(k.name, c.name) as name
    from customers c left join customers k on k.id = c.merged_into_id
    where c.id in (${uuids(ids)})`);
  return new Map(rows.map((r) => [r.was, { id: r.id, name: r.name }]));
}

/** The one id a record names, followed through a merge. */
export const keptId = async (tx: Tx, id: string): Promise<string> =>
  (await keptCustomers(tx, [id])).get(id)?.id ?? id;

/** A customer's own id and those of the copies merged into them. */
export async function idsOf(tx: Tx, id: string): Promise<string[]> {
  const copies = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.mergedIntoId, id));
  return [id, ...copies.map((c) => c.id)];
}

/** Whose a record is now, by the id it was written with: the name as it may be shown, and who it is when they are staff. */
export async function peopleOf(tx: Tx, written: readonly string[]) {
  if (written.length === 0)
    return new Map<string, { id: string; name: string; erased: boolean; userId: string | null }>();
  const { rows } = await tx.execute<{
    was: string;
    id: string;
    name: string;
    erased: boolean;
    user_id: string | null;
  }>(sql`
    select c.id as was, k.id, k.name, k.erased_at is not null as erased, m.user_id
    from customers c join customers k on k.id = coalesce(c.merged_into_id, c.id)
    left join memberships m on m.id = k.membership_id
    where c.id in (${uuids([...new Set(written)])})`);
  return new Map(
    rows.map((r) => [
      r.was,
      {
        id: r.id,
        name: r.erased ? DELETED_CUSTOMER : r.name,
        erased: r.erased,
        userId: r.user_id,
      },
    ]),
  );
}

/** Adding, merging and deleting customers of a business wait their turn. */
export const lockCustomers = (tx: Tx, businessId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`customers:${businessId}`}, 0))`);

/** Account 1060 for a member of staff, 1050 for a customer. */
export const owedCode = (c: { membershipId: string | null }): '1050' | '1060' =>
  c.membershipId ? '1060' : '1050';

/** The account what each of them owes is on. */
export async function owedCodes(tx: Tx, customerIds: readonly string[]) {
  const ids = [...new Set(customerIds)];
  const rows = ids.length
    ? await tx
        .select({ id: customers.id, membershipId: customers.membershipId })
        .from(customers)
        .where(inArray(customers.id, ids))
    : [];
  return new Map(rows.map((r) => [r.id, owedCode(r)]));
}

/** This person owes it themselves, by whichever of their memberships they are signed in. */
export async function isOwnAccount(tx: Tx, userId: string, customerId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: customers.id })
    .from(customers)
    .innerJoin(memberships, eq(memberships.id, customers.membershipId))
    .where(and(eq(customers.id, customerId), eq(memberships.userId, userId)));
  return !!row;
}

/** Refuses what somebody would do to what they owe themselves (403 `OWN_CREDIT`). */
export async function assertNotOwn(
  tx: Tx,
  customerId: string,
  userIds: readonly (string | undefined)[],
  does: string,
): Promise<void> {
  for (const userId of userIds)
    if (userId && (await isOwnAccount(tx, userId, customerId))) throw ownCredit(does);
}

/** The people behind the staff accounts of a business, by the account's id. */
async function holdersOf(tx: Tx, businessId: string, enabled: boolean) {
  const { rows } = await tx.execute<{
    id: string;
    membership_id: string;
    user_id: string;
    works: boolean;
  }>(sql`
    select c.id, c.membership_id, m.user_id, u.is_active and exists (
      select 1 from memberships n where n.user_id = m.user_id and n.is_active
        and (n.business_id is null or n.business_id = c.business_id)
    ) as works
    from customers c join memberships m on m.id = c.membership_id join users u on u.id = m.user_id
    where c.business_id = ${businessId}`);
  return new Map(
    rows.map((r): [string, StaffHolder] => [
      r.id,
      {
        membershipId: r.membership_id,
        userId: r.user_id,
        state: enabled ? (r.works ? 'open' : 'left') : 'off',
      },
    ]),
  );
}

/**
 * Accounts of a business, each with what is left of its bills: the customers', the staff's or everybody's. With ids, of
 * these people whoever they are (a merged copy has none any more).
 */
export async function loadAccounts(
  tx: Tx,
  businessId: string,
  customerIds?: readonly string[],
  who: 'guests' | 'staff' | 'all' = customerIds ? 'all' : 'guests',
): Promise<Map<string, Account>> {
  if (customerIds?.length === 0) return new Map();
  const found = await tx
    .select({ account: guestAccounts })
    .from(guestAccounts)
    .innerJoin(customers, eq(customers.id, guestAccounts.customerId))
    .where(
      and(
        eq(guestAccounts.businessId, businessId),
        isNull(customers.mergedIntoId),
        who === 'guests' ? isNull(customers.membershipId) : undefined,
        who === 'staff' ? isNotNull(customers.membershipId) : undefined,
        customerIds ? inArray(guestAccounts.customerId, [...customerIds]) : undefined,
      ),
    );
  const rows = found.map((f) => f.account);
  if (rows.length === 0) return new Map();
  const { holdDays, staffEnabled } = await creditSettings(tx, businessId);
  const holders =
    who === 'guests'
      ? new Map<string, StaffHolder>()
      : await holdersOf(tx, businessId, staffEnabled);
  const today = await businessDay(tx, businessId);
  const whose = sql`coalesce(c.merged_into_id, c.id)`;
  const only = customerIds ? sql`and ${whose} in (${uuids(customerIds)})` : sql``;
  const charged = await tx.execute<{
    customer_id: string;
    order_id: string;
    order_number: number;
    day: string;
    status: string;
    location_name: string;
    at: string;
    due_on: string | null;
    charged: string;
    refunded: string;
    approved_by_name: string | null;
  }>(sql`
    select ${whose} as customer_id, p.order_id, o.order_number, o.trading_day::text as day, o.status, l.name as location_name,
      to_char(min(p.created_at) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
      min(p.due_on)::text as due_on,
      coalesce(sum(p.amount_minor + p.tip_minor) filter (where p.kind = 'payment'), 0) as charged,
      coalesce(sum(p.amount_minor + p.tip_minor) filter (where p.kind = 'refund'), 0) as refunded,
      max(p.approved_by_name) filter (where p.kind = 'payment') as approved_by_name
    from payments p
    join customers c on c.id = p.customer_id
    join orders o on o.id = p.order_id
    join locations l on l.id = p.location_id
    where p.business_id = ${businessId} and p.method = 'account' ${only}
    group by 1, p.order_id, o.order_number, o.trading_day, o.status, l.name`);
  // A typed invoice is on the account like a bill. One for bills already there adds nothing.
  const invoiced = await tx.execute<{
    customer_id: string;
    id: string;
    number: number;
    day: string;
    location_name: string;
    at: string;
    due_on: string;
    charged: string;
    refunded: string;
  }>(sql`
    select ${whose} as customer_id, i.id, i.number, i.entry_date::text as day, l.name as location_name,
      to_char(i.issued_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at, i.due_on::text as due_on,
      i.total_minor as charged,
      coalesce((select sum(n.total_minor) from credit_notes n where n.invoice_id = i.id), 0) as refunded
    from invoices i
    join customers c on c.id = i.customer_id
    join locations l on l.id = i.location_id
    where i.business_id = ${businessId} and i.kind = 'sale' and i.status = 'issued' ${only}`);
  const paid = await tx.execute<{
    customer_id: string;
    amount: string;
    last_payment_on: string | null;
  }>(sql`
    select ${whose} as customer_id,
      sum(case when e.kind = 'payout' then -e.amount_minor else e.amount_minor end) as amount,
      (max(e.entry_date) filter (where e.kind = 'payment'))::text as last_payment_on
    from guest_credit_entries e
    join customers c on c.id = e.customer_id
    where e.business_id = ${businessId} and e.undone_at is null ${only}
    group by 1`);
  const paidBy = new Map(paid.rows.map((p) => [p.customer_id, p]));
  // A debt moved here is on the account like a bill, due when the oldest it came from was; moved away it pays bills there.
  const moved = await tx.execute<{
    id: string;
    from_id: string;
    to_id: string;
    from_name: string;
    amount: string;
    day: string;
    due_on: string;
    at: string;
  }>(sql`
    select t.id, coalesce(f.merged_into_id, f.id) as from_id, coalesce(g.merged_into_id, g.id) as to_id,
      coalesce(k.name, f.name) as from_name,
      t.amount_minor as amount, t.entry_date::text as day, t.due_on::text as due_on,
      to_char(t.decided_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
    from credit_transfers t
    join customers f on f.id = t.from_customer_id left join customers k on k.id = f.merged_into_id
    join customers g on g.id = t.to_customer_id
    where t.business_id = ${businessId} and t.status = 'approved' and t.undone_at is null`);
  const movedAway = new Map<string, number>();
  for (const t of moved.rows)
    movedAway.set(t.from_id, (movedAway.get(t.from_id) ?? 0) + Number(t.amount));
  const billsOf = new Map<string, Omit<AccountBill, 'leftMinor'>[]>();
  const add = (customerId: string, bill: Omit<AccountBill, 'leftMinor'>) => {
    const list = billsOf.get(customerId);
    if (list) list.push(bill);
    else billsOf.set(customerId, [bill]);
  };
  for (const c of charged.rows)
    add(c.customer_id, {
      orderId: c.order_id,
      orderNumber: c.order_number,
      invoice: null,
      movedFrom: null,
      day: c.day,
      locationName: c.location_name,
      at: c.at,
      dueOn: c.due_on ?? c.day,
      chargedMinor: Number(c.charged),
      refundedMinor: Number(c.refunded),
      billOpen: c.status === 'open',
      approvedByName: c.approved_by_name,
    });
  for (const i of invoiced.rows)
    add(i.customer_id, {
      orderId: i.id,
      orderNumber: null,
      invoice: { id: i.id, number: invoiceNo(i.number) },
      movedFrom: null,
      day: i.day,
      locationName: i.location_name,
      at: i.at,
      dueOn: i.due_on,
      chargedMinor: Number(i.charged),
      refundedMinor: Number(i.refunded),
      billOpen: false,
      approvedByName: null,
    });
  for (const t of moved.rows)
    add(t.to_id, {
      orderId: t.id,
      orderNumber: null,
      invoice: null,
      movedFrom: t.from_name,
      day: t.day,
      locationName: '',
      at: t.at,
      dueOn: t.due_on,
      chargedMinor: Number(t.amount),
      refundedMinor: 0,
      billOpen: false,
      approvedByName: null,
    });
  return new Map(
    rows.map((a) => {
      const given = paidBy.get(a.customerId);
      const paidMinor = Number(given?.amount ?? 0) + (movedAway.get(a.customerId) ?? 0);
      const { owedMinor, bills } = settleCredit(billsOf.get(a.customerId) ?? [], paidMinor);
      const oldestDueOn = bills.find((b) => b.leftMinor > 0)?.dueOn ?? null;
      const account: Account = {
        customerId: a.customerId,
        staff: holders.get(a.customerId) ?? null,
        limitMinor: a.limitMinor,
        dueDays: a.dueDays,
        held: a.heldAt
          ? { at: a.heldAt, byName: a.heldByName ?? '', reason: a.holdReason ?? '' }
          : null,
        openedAt: a.createdAt,
        openedByName: a.openedByName,
        owedMinor,
        overLimit: owedMinor > a.limitMinor,
        oldestDueOn,
        hold: creditHold({ heldByHand: a.heldAt !== null, oldestDueOn, holdDays, today }),
        bills,
        aging: creditAging(bills, today),
        lastPaymentOn: given?.last_payment_on ?? null,
        paidMinor,
        onOpenBillsMinor: bills
          .filter((b) => b.billOpen)
          .reduce((n, b) => n + b.chargedMinor - b.refundedMinor, 0),
      };
      return [a.customerId, account];
    }),
  );
}

/** What guests owe against account 1050 (or staff against 1060); bills still open are not in the books yet, nor payments made towards them. */
export function creditAgainstBooks(accounts: Iterable<Account>, booksMinor: number) {
  let owedMinor = 0;
  let onOpenBillsMinor = 0;
  for (const a of accounts) {
    owedMinor += a.owedMinor;
    onOpenBillsMinor += a.onOpenBillsMinor;
  }
  return {
    owedMinor,
    onOpenBillsMinor,
    booksMinor,
    matchesBooks: booksMinor === owedMinor - onOpenBillsMinor,
  };
}

export const summaryOf = (a: Account): CreditSummary => ({
  owedMinor: a.owedMinor,
  limitMinor: a.limitMinor,
  dueDays: a.dueDays,
  hold: a.hold,
  overLimit: a.overLimit,
  oldestDueOn: a.oldestDueOn,
});

/**
 * For the till. The cloud always knows the balance; only a Relay can have an old one. What a colleague owes is shown to
 * nobody who may not approve it.
 */
export function posCreditOf(a: Account | undefined, showsStaff = true): PosCredit | null {
  if (!a) return null;
  const numbers = {
    owedMinor: a.owedMinor,
    limitMinor: a.limitMinor,
    hold: a.hold,
    mayBeOld: false,
  };
  if (!a.staff) return numbers;
  const staff = { state: a.staff.state, shown: showsStaff };
  return showsStaff
    ? { ...numbers, staff }
    : { owedMinor: 0, limitMinor: 0, hold: null, mayBeOld: false, staff };
}

/** Everything that changes one account's balance queues here, so the balance checked is the one it changes. */
export const lockAccount = (tx: Tx, customerId: string) =>
  tx
    .select({ customerId: guestAccounts.customerId })
    .from(guestAccounts)
    .where(eq(guestAccounts.customerId, customerId))
    .for('update');

/** Who an account is of: a customer of this business whose details are still there, or a member of staff. */
export async function holderIn(tx: Tx, businessId: string, customerId: string) {
  const [c] = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.id, customerId),
        eq(customers.businessId, businessId),
        isNull(customers.erasedAt),
      ),
    );
  // A tablet that still shows a merged copy gets this too, and finds the kept one when it searches again.
  if (!c) throw notFound('Customer not found');
  return c;
}

/** A customer of this business, never a staff account. */
export async function customerIn(tx: Tx, businessId: string, customerId: string) {
  const c = await holderIn(tx, businessId, customerId);
  if (c.membershipId) throw notFound('Customer not found');
  return c;
}

/** Before a bill goes on an account at the till: may it, and when is it due. */
export async function chargeAccount(
  tx: Tx,
  input: {
    businessId: string;
    customerId: string;
    amountMinor: number;
    day: string;
    /** Who takes it, and whether they may approve it themselves. */
    takenBy: { userId: string; manager: boolean };
    /** Whose PIN approved it. */
    approvedBy: { userId: string } | null;
  },
): Promise<{ dueOn: string; staff: boolean }> {
  await holderIn(tx, input.businessId, input.customerId);
  await lockAccount(tx, input.customerId);
  const account = (await loadAccounts(tx, input.businessId, [input.customerId])).get(
    input.customerId,
  );
  const owes = (userId: string) => account?.staff?.userId === userId;
  const { takenBy, approvedBy } = input;
  // A manager who puts their own bill on their account is asked for another one's PIN.
  const approver: CreditApprover = approvedBy
    ? owes(approvedBy.userId)
      ? 'own'
      : 'manager'
    : takenBy.manager && !owes(takenBy.userId)
      ? 'manager'
      : 'none';
  checkCredit(posCreditOf(account), input.amountMinor, approver);
  return { dueOn: addDays(input.day, account!.dueDays), staff: account!.staff !== null };
}

/**
 * The customers a Relay keeps for the till, with what they owe, and staff accounts (`staff`) when it is new enough to ask
 * a manager for them. `lastSeq` must be read before this, in the same
 * transaction: a batch arriving in between is then counted twice for a moment, never missed.
 */
export async function relayCustomers(
  tx: Tx,
  businessId: string,
  lastSeq: number,
  since: string | undefined,
  staff: boolean,
): Promise<RelayCustomers> {
  const { holdDays } = await creditSettings(tx, businessId);
  const accounts = await loadAccounts(tx, businessId, undefined, staff ? 'all' : 'guests');
  const people = await tx
    .select({ id: memberships.id, userId: memberships.userId })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .orderBy(asc(memberships.id));
  const rows = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.businessId, businessId),
        isNull(customers.erasedAt),
        staff ? undefined : isNull(customers.membershipId),
      ),
    )
    .orderBy(asc(customers.name), asc(customers.id));
  const data = {
    holdDays,
    customers: rows.map((c) => {
      const a = accounts.get(c.id);
      return {
        id: c.id,
        name: c.name,
        isCompany: c.isCompany,
        phoneEnd: c.phone ? c.phone.replace(/\D/g, '').slice(-4) || null : null,
        credit: a
          ? {
              owedMinor: a.owedMinor,
              limitMinor: a.limitMinor,
              heldByHand: a.held !== null,
              oldestDueOn: a.oldestDueOn,
            }
          : null,
        ...(a?.staff
          ? {
              staff: {
                membershipIds: people.filter((p) => p.userId === a.staff!.userId).map((p) => p.id),
                state: a.staff.state,
              },
            }
          : {}),
      };
    }),
  };
  const version = sha256(JSON.stringify(data));
  return { version, lastSeq, ...(version === since ? {} : { data }) };
}
