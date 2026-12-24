import { schema } from '@tably/db/pg';
import {
  addDays,
  creditAging,
  creditHold,
  settleCredit,
  tradingDay,
  type CreditAging,
  type CreditBill,
  type CreditSummary,
  type PosCredit,
  type RelayCustomers,
} from '@tably/domain';
import { checkCredit } from '@tably/pos-core';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { sha256 } from '../auth/crypto';
import type { Tx } from '../db';
import { notFound } from '../errors';

/*
 * What guests owe. Nothing is stored but the bills put on an account (`payments` of method `account`), the refunds given
 * back to it and `guest_credit_entries` (payments and write-offs): the balance, what is left of each bill and whether the
 * account is on hold are worked out here, for HQ, the tills and the Relays alike.
 */

const { businesses, customers, guestAccounts, guestCreditEntries, locations } = schema;

export interface AccountBill extends CreditBill {
  orderNumber: number;
  day: string;
  locationName: string;
  /** The bill is still open (part of it on the account): not in the books until it closes. */
  billOpen: boolean;
  approvedByName: string | null;
  leftMinor: number;
}

export interface Account extends CreditSummary {
  customerId: string;
  held: { at: Date; byName: string; reason: string } | null;
  openedAt: Date;
  openedByName: string;
  bills: AccountBill[];
  aging: CreditAging;
  lastPaymentOn: string | null;
  /** Of what is owed: on bills not closed yet. */
  onOpenBillsMinor: number;
}

/** The latest trading day of the business's locations: today, for due dates. */
export async function businessDay(tx: Tx, businessId: string): Promise<string> {
  const rows = await tx
    .select({ timezone: locations.timezone, rollover: locations.dayRolloverHour })
    .from(locations)
    .where(eq(locations.businessId, businessId));
  const days = rows.map((l) => tradingDay(new Date(), l.timezone, l.rollover)).sort();
  return days.at(-1) ?? new Date().toISOString().slice(0, 10);
}

export async function creditSettings(tx: Tx, businessId: string) {
  const [biz] = await tx
    .select({
      limitMinor: businesses.creditLimitMinor,
      dueDays: businesses.creditDueDays,
      holdDays: businesses.creditHoldDays,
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

/** Accounts of a business (or of these customers), each with what is left of its bills. */
export async function loadAccounts(
  tx: Tx,
  businessId: string,
  customerIds?: readonly string[],
): Promise<Map<string, Account>> {
  if (customerIds?.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(guestAccounts)
    .where(
      and(
        eq(guestAccounts.businessId, businessId),
        customerIds ? inArray(guestAccounts.customerId, [...customerIds]) : undefined,
      ),
    );
  if (rows.length === 0) return new Map();
  const { holdDays } = await creditSettings(tx, businessId);
  const today = await businessDay(tx, businessId);
  const only = customerIds ? sql`and p.customer_id in (${uuids(customerIds)})` : sql``;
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
    select p.customer_id, p.order_id, o.order_number, o.trading_day::text as day, o.status, l.name as location_name,
      to_char(min(p.created_at) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
      min(p.due_on)::text as due_on,
      coalesce(sum(p.amount_minor + p.tip_minor) filter (where p.kind = 'payment'), 0) as charged,
      coalesce(sum(p.amount_minor + p.tip_minor) filter (where p.kind = 'refund'), 0) as refunded,
      max(p.approved_by_name) filter (where p.kind = 'payment') as approved_by_name
    from payments p
    join orders o on o.id = p.order_id
    join locations l on l.id = p.location_id
    where p.business_id = ${businessId} and p.method = 'account' and p.customer_id is not null ${only}
    group by p.customer_id, p.order_id, o.order_number, o.trading_day, o.status, l.name`);
  const paid = await tx
    .select({
      customerId: guestCreditEntries.customerId,
      amount: sql<string>`sum(${guestCreditEntries.amountMinor})`,
      lastPaymentOn: sql<
        string | null
      >`max(${guestCreditEntries.entryDate}) filter (where ${guestCreditEntries.kind} = 'payment')::text`,
    })
    .from(guestCreditEntries)
    .where(
      and(
        eq(guestCreditEntries.businessId, businessId),
        isNull(guestCreditEntries.undoneAt),
        customerIds ? inArray(guestCreditEntries.customerId, [...customerIds]) : undefined,
      ),
    )
    .groupBy(guestCreditEntries.customerId);
  const paidBy = new Map(paid.map((p) => [p.customerId, p]));
  const billsOf = new Map<string, Omit<AccountBill, 'leftMinor'>[]>();
  for (const c of charged.rows) {
    const list = billsOf.get(c.customer_id) ?? [];
    list.push({
      orderId: c.order_id,
      orderNumber: c.order_number,
      day: c.day,
      locationName: c.location_name,
      at: c.at,
      dueOn: c.due_on ?? c.day,
      chargedMinor: Number(c.charged),
      refundedMinor: Number(c.refunded),
      billOpen: c.status === 'open',
      approvedByName: c.approved_by_name,
    });
    billsOf.set(c.customer_id, list);
  }
  return new Map(
    rows.map((a) => {
      const given = paidBy.get(a.customerId);
      const { owedMinor, bills } = settleCredit(
        billsOf.get(a.customerId) ?? [],
        Number(given?.amount ?? 0),
      );
      const oldestDueOn = bills.find((b) => b.leftMinor > 0)?.dueOn ?? null;
      const account: Account = {
        customerId: a.customerId,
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
        lastPaymentOn: given?.lastPaymentOn ?? null,
        onOpenBillsMinor: bills
          .filter((b) => b.billOpen)
          .reduce((n, b) => n + b.chargedMinor - b.refundedMinor, 0),
      };
      return [a.customerId, account];
    }),
  );
}

/** What guests owe against account 1050; bills still open are not in the books yet, nor payments made towards them. */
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

/** The cloud always knows the balance; only a Relay can have an old one. */
export const posCreditOf = (a: Account | undefined): PosCredit | null =>
  a ? { owedMinor: a.owedMinor, limitMinor: a.limitMinor, hold: a.hold, mayBeOld: false } : null;

/** Everything that changes one account's balance queues here, so the balance checked is the one it changes. */
export const lockAccount = (tx: Tx, customerId: string) =>
  tx
    .select({ customerId: guestAccounts.customerId })
    .from(guestAccounts)
    .where(eq(guestAccounts.customerId, customerId))
    .for('update');

/** A customer of this business whose details are still there. */
export async function customerIn(tx: Tx, businessId: string, customerId: string) {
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
  if (!c) throw notFound('Customer not found');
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
    /** The person taking it may approve, or a manager's PIN did. */
    manager: boolean;
  },
): Promise<{ dueOn: string }> {
  await customerIn(tx, input.businessId, input.customerId);
  await lockAccount(tx, input.customerId);
  const account = (await loadAccounts(tx, input.businessId, [input.customerId])).get(
    input.customerId,
  );
  checkCredit(posCreditOf(account), input.amountMinor, input.manager);
  return { dueOn: addDays(input.day, account!.dueDays) };
}

/**
 * The customers a Relay keeps for the till, with what they owe. `lastSeq` must be read before this, in the same
 * transaction: a batch arriving in between is then counted twice for a moment, never missed.
 */
export async function relayCustomers(
  tx: Tx,
  businessId: string,
  lastSeq: number,
  since: string | undefined,
): Promise<RelayCustomers> {
  const { holdDays } = await creditSettings(tx, businessId);
  const accounts = await loadAccounts(tx, businessId);
  const rows = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.businessId, businessId), isNull(customers.erasedAt)))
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
      };
    }),
  };
  const version = sha256(JSON.stringify(data));
  return { version, lastSeq, ...(version === since ? {} : { data }) };
}
