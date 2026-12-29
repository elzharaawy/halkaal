import { schema } from '@tably/db/pg';
import {
  CREDIT_PAID_BACK_REASON,
  CREDIT_PAID_REASON,
  daysLate,
  tradingDay,
  type CreditAccountView,
  type CreditPaymentInput,
  type CreditPayoutInput,
  type CurrencyCode,
} from '@tably/domain';
import {
  countedDrawerReversal,
  guestCreditPaymentEntry,
  guestCreditPayoutEntry,
  LedgerError,
} from '@tably/ledger';
import { checkCreditPayout, checkDebtPayment } from '@tably/pos-core';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, assertLocationAccess, conflict } from '../authz';
import type { Tx } from '../db';
import {
  drawerStillCounting,
  payFromDrawer,
  payIntoDrawer,
  returnToDrawer,
  takeBackFromDrawer,
} from '../drawer';
import { AppError, forbidden, notFound } from '../errors';
import { lockBank, nameOf } from '../finance/bank';
import { assertVenue } from '../head-office';
import { billsOnInvoices } from '../invoices/customer';
import type { LedgerService } from '../ledger/ledger-service';
import { placesOf } from '../routes/reports';
import {
  assertNotOwn,
  businessDay,
  holderIn,
  idsOf,
  keptCustomers,
  keptId,
  loadAccounts,
  lockAccount,
  owedCode,
  type Account,
} from './accounts';
import type { CustomerDb } from './merge';

/*
 * What HQ does with one account: take a payment, pay credit back, put it on hold, undo a record. The same for a customer
 * and for a member of staff, but for the account it is on, who may (`Desk`), and that nobody does it to their own.
 */

const { businesses, guestAccounts, guestCreditEntries, locations, payPeriods, payRuns, shifts } =
  schema;
type Places = Awaited<ReturnType<typeof placesOf>>;
type LocationDb = typeof locations.$inferSelect;

/** Who is at it, and which accounts their page is about: another kind is not found there. */
export interface Desk {
  readonly c: AccessClaims;
  readonly staff: boolean;
}

const blank = (s: string | null | undefined) => s?.trim() || null;

const CREDIT_RECORDS = {
  payment: { noun: 'payment', sourceType: 'guest_credit_payment' },
  write_off: { noun: 'write-off', sourceType: 'guest_credit_write_off' },
  payout: { noun: 'payout', sourceType: 'guest_credit_payout' },
} as const;

/** The customer (or the staff account), their business checked against the caller. */
export async function reach(tx: Tx, desk: Desk, id: string, settling = false) {
  const { customers } = schema;
  const [row] = await tx.select().from(customers).where(eq(customers.id, id));
  if (!row || (row.membershipId !== null) !== desk.staff)
    throw notFound(desk.staff ? 'Staff account not found' : 'Customer not found');
  if (row.mergedIntoId) {
    const kept = (await keptCustomers(tx, [row.id])).get(row.id)!;
    throw conflict(`${row.name} was merged into ${kept.name}: change it there`, 'CUSTOMER_MERGED');
  }
  // Deleted, and a Relay's late bill or a refund moved their account since: it can still be seen and settled.
  if (row.erasedAt) {
    const account = (await loadAccounts(tx, row.businessId, [row.id])).get(row.id);
    if (!settling || !account?.owedMinor) throw notFound('Customer not found');
  }
  if (desk.staff) assertBusinessWide(desk.c, row.businessId);
  const places = await placesOf(tx, desk.c, row.businessId, undefined);
  return { customer: row, places };
}

/** The same with their account, locked against another change of the balance. */
export async function accountOf(tx: Tx, desk: Desk, id: string, settling = false) {
  const { customer } = await reach(tx, desk, id, settling);
  await lockAccount(tx, customer.id);
  const account = (await loadAccounts(tx, customer.businessId, [customer.id])).get(customer.id);
  if (!account) throw conflict('This customer has no guest credit account', 'NO_CREDIT_ACCOUNT');
  return { customer, account };
}

/** A form sent twice records once: the first one's row, or null when there is none yet. */
export async function sentBefore(
  tx: Tx,
  id: string,
  customerId: string,
  kind: 'payment' | 'payout',
  amountMinor: number,
) {
  const [row] = await tx.select().from(guestCreditEntries).where(eq(guestCreditEntries.id, id));
  if (row?.undoneAt) throw conflict('That record was undone: start again', 'ALREADY_UNDONE');
  if (
    row &&
    ((await keptId(tx, row.customerId)) !== customerId ||
      row.kind !== kind ||
      row.amountMinor !== amountMinor)
  )
    throw conflict('That id belongs to another record', 'ID_TAKEN');
  return row ?? null;
}

export async function currencyOf(tx: Tx, businessId: string) {
  const [b] = await tx
    .select({ currency: businesses.currency })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  return b!.currency as CurrencyCode;
}

const todayAt = (l: LocationDb) => tradingDay(new Date(), l.timezone, l.dayRolloverHour);

/** Where money of a payment or payout moves, and that its day can be. */
async function placeAndDay(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: { locationId: string; paidOn: string; method: string },
) {
  const [loc] = await tx.select().from(locations).where(eq(locations.id, b.locationId));
  if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
  assertLocationAccess(c, loc);
  await assertVenue(tx, loc.id);
  const today = todayAt(loc);
  if (b.paidOn > today)
    throw new AppError(400, 'BAD_DATE', 'A payment cannot be dated in the future');
  if (b.method === 'cash' && b.paidOn !== today)
    throw new AppError(400, 'BAD_DATE', 'Cash moves through the drawer that is open today');
  return loc;
}

/** Money for a debt, or credit paid back: the record and its entry. `id` is the form's, so sent twice it counts once. */
async function moveMoney(
  tx: Tx,
  ledger: LedgerService,
  desk: Desk,
  customerId: string,
  kind: 'payment' | 'payout',
  b: CreditPaymentInput | CreditPayoutInput,
): Promise<{ id: string }> {
  const { c } = desk;
  const { customer } = await reach(tx, desk, customerId, true);
  const { businessId, name } = customer;
  const paying = kind === 'payment';
  if (!paying) assertBusinessWide(c, businessId);
  if (desk.staff)
    await assertNotOwn(tx, customer.id, [c.sub], paying ? 'takes a payment for' : 'pays out');
  // Bank, account, then drawer: the same order as every other posting that takes them.
  await lockBank(tx, businessId);
  const { account } = await accountOf(tx, desk, customer.id, true);
  const before = await sentBefore(tx, b.id, customer.id, kind, b.amountMinor);
  if (before) return { id: before.id };
  const loc = await placeAndDay(tx, c, businessId, b);
  if (paying) checkDebtPayment(b.amountMinor, account.owedMinor, name);
  else checkCreditPayout(b.amountMinor, account.owedMinor, name);
  const byName = await nameOf(tx, c.sub);
  const cashMovementId =
    b.method === 'cash'
      ? await (paying ? payIntoDrawer : payFromDrawer)(tx, {
          orgId: c.org,
          locationId: loc.id,
          amountMinor: b.amountMinor,
          reason: paying ? CREDIT_PAID_REASON : CREDIT_PAID_BACK_REASON,
          byName,
        })
      : null;
  await tx.insert(guestCreditEntries).values({
    id: b.id,
    orgId: c.org,
    businessId,
    customerId: customer.id,
    kind,
    entryDate: b.paidOn,
    method: b.method,
    locationId: loc.id,
    amountMinor: b.amountMinor,
    reference: blank(b.reference),
    cashMovementId,
    byName,
  });
  const code = await ledger.accountsByCode(tx, businessId);
  const moneyAccountId = code({ cash: '1000', card: '1010', bank: '1100' }[b.method]);
  const entry = {
    orgId: c.org,
    businessId,
    locationId: loc.id,
    entryDate: b.paidOn,
    currency: await currencyOf(tx, businessId),
    id: b.id,
    amountMinor: b.amountMinor,
    owedAccountId: code(owedCode(customer)),
  };
  await ledger.postInTx(
    tx,
    paying
      ? guestCreditPaymentEntry({ ...entry, paidIntoAccountId: moneyAccountId })
      : guestCreditPayoutEntry({ ...entry, paidFromAccountId: moneyAccountId }),
  );
  return { id: b.id };
}

export const takePayment = (
  tx: Tx,
  ledger: LedgerService,
  desk: Desk,
  customerId: string,
  b: CreditPaymentInput,
) => moveMoney(tx, ledger, desk, customerId, 'payment', b);

export const payOut = (
  tx: Tx,
  ledger: LedgerService,
  desk: Desk,
  customerId: string,
  b: CreditPayoutInput,
) => moveMoney(tx, ledger, desk, customerId, 'payout', b);

/** Put an account on hold with a reason, or take it off. */
export async function setHold(tx: Tx, desk: Desk, customerId: string, reason: string | null) {
  const { customer, account } = await accountOf(tx, desk, customerId);
  assertBusinessWide(desk.c, customer.businessId);
  if (desk.staff)
    await assertNotOwn(
      tx,
      customer.id,
      [desk.c.sub],
      reason ? 'puts a hold on' : 'takes the hold off',
    );
  await tx
    .update(guestAccounts)
    .set(
      reason
        ? {
            heldAt: new Date(),
            heldByName: await nameOf(tx, desk.c.sub),
            holdReason: reason,
          }
        : { heldAt: null, heldByName: null, holdReason: null },
    )
    .where(eq(guestAccounts.customerId, customer.id));
  return { customer, account };
}

/** Undo a payment, a write-off or credit paid back: the balance is as before, its entry reversed today. */
export async function undoRecord(
  tx: Tx,
  ledger: LedgerService,
  c: AccessClaims,
  id: string,
  reason: string,
): Promise<{ id: string }> {
  const read = async () => {
    const [row] = await tx.select().from(guestCreditEntries).where(eq(guestCreditEntries.id, id));
    if (!row) throw notFound('Record not found');
    return row;
  };
  const { customerId: writtenFor, businessId } = await read();
  await placesOf(tx, c, businessId, undefined);
  await lockBank(tx, businessId);
  const customerId = await keptId(tx, writtenFor);
  await lockAccount(tx, customerId);
  const row = await read();
  if (row.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
  // A customer deleted on request owes nothing, and nothing may make them owe again.
  const holder = await holderIn(tx, businessId, customerId);
  if (!c.perms.includes(holder.membershipId ? 'staff_credit:manage' : 'customers:manage'))
    throw notFound('Record not found');
  if (holder.membershipId) {
    assertBusinessWide(c, businessId);
    await assertNotOwn(tx, customerId, [c.sub], 'undoes something on');
  }
  const byName = await nameOf(tx, c.sub);
  let today = await businessDay(tx, businessId);
  let counted = false;
  const { noun, sourceType } = CREDIT_RECORDS[row.kind];
  if (row.kind !== 'payment') {
    assertBusinessWide(c, businessId);
    if (!c.perms.includes('customers:write_off'))
      throw forbidden(`Only an owner can undo a ${noun}`, 'MISSING_PERMISSION');
  }
  if (row.kind !== 'write_off') {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, row.locationId!));
    assertLocationAccess(c, loc!);
    today = todayAt(loc!);
    if (row.cashMovementId) counted = !(await drawerStillCounting(tx, row.cashMovementId));
    if (row.cashMovementId && !counted)
      await (row.kind === 'payout' ? returnToDrawer : takeBackFromDrawer)(tx, row.cashMovementId, {
        orgId: row.orgId,
        locationId: row.locationId!,
        amountMinor: row.amountMinor,
        reason: `Guest credit ${noun} undone`,
        byName,
      });
  }
  const source = { type: sourceType, id: row.id };
  const original = await ledger.entryOfSource(tx, businessId, source);
  // Never before the entry itself, which a locked month may have moved on.
  const entryDate = [today, row.entryDate, original.entryDate].sort().at(-1)!;
  const description = `Undone guest credit ${noun}: ${reason}`;
  if (counted) {
    // The drawer's count took the cash as received: what was missing showed as short then, and is taken back there.
    const code = await ledger.accountsByCode(tx, businessId);
    try {
      await ledger.postInTx(
        tx,
        countedDrawerReversal(original, entryDate, description, {
          cashAccountId: code('1000'),
          overShortAccountId: code('6100'),
        }),
      );
    } catch (error) {
      if (error instanceof LedgerError)
        throw conflict(`It cannot be undone now: ${error.message}`, error.code);
      throw error;
    }
  } else await ledger.reverseSource(tx, businessId, source, entryDate, description);
  await tx
    .update(guestCreditEntries)
    .set({
      undoneAt: new Date(),
      undoneByName: byName,
      undoneByMembershipId: c.mid,
      undoneReason: reason,
    })
    .where(eq(guestCreditEntries.id, row.id));
  return { id: row.id };
}

/** An account as its page shows it: the bills, and what was paid, written off and paid back. */
export async function accountView(
  tx: Tx,
  customer: Pick<CustomerDb, 'id' | 'businessId'>,
  account: Account,
  today: string,
): Promise<CreditAccountView> {
  const ids = await idsOf(tx, customer.id);
  const entries = await tx
    .select({ e: guestCreditEntries, from: payPeriods.startsOn, to: payPeriods.endsOn })
    .from(guestCreditEntries)
    .leftJoin(payRuns, eq(payRuns.id, guestCreditEntries.payRunId))
    .leftJoin(payPeriods, eq(payPeriods.id, payRuns.payPeriodId))
    .where(inArray(guestCreditEntries.customerId, ids))
    .orderBy(desc(guestCreditEntries.entryDate), desc(guestCreditEntries.createdAt));
  const onInvoice = await billsOnInvoices(tx, ids);
  const names = new Map(
    (
      await tx
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(eq(locations.businessId, customer.businessId))
    ).map((l) => [l.id, l.name]),
  );
  return {
    openedOn: account.openedAt.toISOString().slice(0, 10),
    openedByName: account.openedByName,
    held: account.held ? { ...account.held, at: account.held.at.toISOString() } : null,
    bills: account.bills.map((b) => ({
      orderId: b.orderNumber === null ? null : b.orderId,
      orderNumber: b.orderNumber,
      invoice: b.invoice ?? onInvoice.get(b.orderId) ?? null,
      movedFrom: b.movedFrom,
      day: b.day,
      locationName: b.locationName,
      dueOn: b.dueOn,
      daysLate: b.leftMinor > 0 ? daysLate(b.dueOn, today) : 0,
      chargedMinor: b.chargedMinor,
      refundedMinor: b.refundedMinor,
      leftMinor: b.leftMinor,
      approvedByName: b.approvedByName,
    })),
    entries: entries.map(({ e, from, to }) => ({
      id: e.id,
      kind: e.kind,
      entryDate: e.entryDate,
      method: e.method,
      amountMinor: e.amountMinor,
      reference: e.reference,
      reason: e.reason,
      payRun: from && to ? { from, to } : null,
      locationName: names.get(e.locationId ?? '') ?? null,
      byName: e.byName,
      undone: e.undoneAt
        ? {
            byName: e.undoneByName ?? '',
            reason: e.undoneReason ?? '',
            at: e.undoneAt.toISOString(),
          }
        : null,
    })),
  };
}

/** Where the reader can take a payment, and whether a drawer is open there. */
export async function paymentPlaces(tx: Tx, places: Places) {
  const venues = places.filter((p) => p.kind === 'venue');
  const drawers = venues.length
    ? await tx
        .select({ locationId: shifts.locationId })
        .from(shifts)
        .where(
          and(
            inArray(
              shifts.locationId,
              venues.map((p) => p.id),
            ),
            eq(shifts.status, 'open'),
            isNull(shifts.countedAt),
          ),
        )
    : [];
  return venues.map((p) => ({
    id: p.id,
    name: p.name,
    today: tradingDay(new Date(), p.timezone, p.dayRolloverHour),
    drawerOpen: drawers.some((d) => d.locationId === p.id),
  }));
}
