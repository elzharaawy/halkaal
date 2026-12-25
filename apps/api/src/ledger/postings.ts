import { schema } from '@tably/db/pg';
import { type CurrencyCode, type Order } from '@tably/domain';
import {
  cashMovementEntry,
  cashOverShortEntry,
  drawerHandover,
  refundEntry,
  saleEntry,
  shiftTakingsEntry,
} from '@tably/ledger';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import { balanceOf, lockCashInTransit } from '../finance/bank';
import type { LedgerService } from './ledger-service';

/*
 * The journal entries the POS posts, shared by the API routes (posting now) and the Relay event apply (posting
 * on the trading day the event happened). `entryDate` is always the caller's choice.
 */

const { accounts, cashMovements, journalEntries, journalLines, orderLines } = schema;

/** Discounts given: a revenue account that carries a debit, so it lowers sales. */
export const DISCOUNT_ACCOUNT = '4900';

/** Cash goes to the drawer (1000), card to card clearing (1010), guest credit to what guests owe (1050). */
export const tenderAccount = (method: string) =>
  method === 'cash' ? '1000' : method === 'account' ? '1050' : '1010';

/** The order row fields an entry needs. */
export interface OrderRef {
  id: string;
  orgId: string;
  businessId: string;
  locationId: string;
  currency: string;
  orderNumber: number;
  tradingDay: string;
}

async function revenueAccounts(tx: Tx, orderId: string) {
  return new Map(
    (
      await tx
        .select({ id: orderLines.id, revenueAccountId: orderLines.revenueAccountId })
        .from(orderLines)
        .where(eq(orderLines.orderId, orderId))
    ).map((l) => [l.id, l.revenueAccountId]),
  );
}

/** The paid order: debit cash / card clearing (amount + tip), credit sales per line, sales tax and tips. */
export async function postSale(
  tx: Tx,
  ledger: LedgerService,
  row: OrderRef,
  order: Order,
  entryDate: string,
) {
  const account = await ledger.accountsByCode(tx, row.businessId);
  const revenueOf = await revenueAccounts(tx, row.id);
  const tenders = new Map<string, number>();
  for (const p of order.payments.filter((x) => x.kind === 'payment')) {
    const accountId = account(tenderAccount(p.method));
    tenders.set(accountId, (tenders.get(accountId) ?? 0) + p.amountMinor + p.tipMinor);
  }
  await ledger.postInTx(
    tx,
    saleEntry({
      orgId: row.orgId,
      businessId: row.businessId,
      locationId: row.locationId,
      entryDate,
      currency: row.currency as CurrencyCode,
      orderId: row.id,
      orderLabel: `#${row.orderNumber} ${row.tradingDay}`,
      taxAccountId: account('2100'),
      discountAccountId: order.discountMinor ? account(DISCOUNT_ACCOUNT) : undefined,
      lines: order.lines
        .filter((l) => l.status !== 'void')
        .map((l) => ({
          revenueAccountId: revenueOf.get(l.id) ?? account('4000'),
          netMinor: l.netMinor,
          taxMinor: l.taxMinor,
          discountMinor: l.discountMinor,
        })),
      tenders: [...tenders].map(([accountId, amountMinor]) => ({ accountId, amountMinor })),
      tips:
        order.tipsMinor > 0
          ? { accountId: account('2200'), amountMinor: order.tipsMinor }
          : undefined,
    }),
  );
}

/** A refund: debit sales, sales tax and tips; credit the tender it was given back in. */
export async function postRefund(
  tx: Tx,
  ledger: LedgerService,
  input: {
    row: OrderRef;
    refundId: string;
    method: string;
    amountMinor: number;
    tipMinor: number;
    parts: { lineId: string; netMinor: number; taxMinor: number; discountMinor?: number }[];
    entryDate: string;
  },
) {
  const { row } = input;
  const account = await ledger.accountsByCode(tx, row.businessId);
  const revenueOf = await revenueAccounts(tx, row.id);
  await ledger.postInTx(
    tx,
    refundEntry({
      orgId: row.orgId,
      businessId: row.businessId,
      locationId: row.locationId,
      entryDate: input.entryDate,
      currency: row.currency as CurrencyCode,
      orderId: row.id,
      refundId: input.refundId,
      refundLabel: `#${row.orderNumber} ${row.tradingDay}`,
      taxAccountId: account('2100'),
      discountAccountId: input.parts.some((p) => p.discountMinor)
        ? account(DISCOUNT_ACCOUNT)
        : undefined,
      lines: input.parts.map((p) => ({
        revenueAccountId: revenueOf.get(p.lineId) ?? account('4000'),
        netMinor: p.netMinor,
        taxMinor: p.taxMinor,
        discountMinor: p.discountMinor,
      })),
      tenders: [
        {
          accountId: account(tenderAccount(input.method)),
          amountMinor: input.amountMinor + input.tipMinor,
        },
      ],
      tips:
        input.tipMinor > 0
          ? { accountId: account('2200'), amountMinor: input.tipMinor }
          : undefined,
    }),
  );
}

/** The drawer fields an entry needs. */
export interface DrawerRef {
  id: string;
  orgId: string;
  businessId: string;
  locationId: string;
  drawerName: string;
}

/** Cash in: debit cash, credit cash in transit. Paid out: debit paid outs, credit cash. */
export async function postCashMovement(
  tx: Tx,
  ledger: LedgerService,
  input: {
    shift: DrawerRef;
    currency: string;
    movementId: string;
    kind: 'in' | 'out';
    amountMinor: number;
    reason: string;
    entryDate: string;
  },
) {
  const { shift } = input;
  const account = await ledger.accountsByCode(tx, shift.businessId);
  await ledger.postInTx(
    tx,
    cashMovementEntry({
      orgId: shift.orgId,
      businessId: shift.businessId,
      locationId: shift.locationId,
      entryDate: input.entryDate,
      currency: input.currency as CurrencyCode,
      cashAccountId: account('1000'),
      movementId: input.movementId,
      kind: input.kind,
      amountMinor: input.amountMinor,
      reason: input.reason,
      cashInAccountId: account('1020'),
      paidOutAccountId: account('6200'),
    }),
  );
}

/**
 * At close: an over or short goes to cash over/short (a drawer that balances posts nothing), and what the drawer took
 * (count less float) moves to cash in transit, where a bank deposit takes it from. That never goes below zero
 * (`drawerHandover`).
 */
export async function postDrawerClose(
  tx: Tx,
  ledger: LedgerService,
  input: {
    shift: DrawerRef & { openingFloatMinor: number };
    currency: string;
    countedMinor: number;
    differenceMinor: number;
    entryDate: string;
  },
) {
  const { shift } = input;
  const account = await ledger.accountsByCode(tx, shift.businessId);
  const base = {
    orgId: shift.orgId,
    businessId: shift.businessId,
    locationId: shift.locationId,
    entryDate: input.entryDate,
    currency: input.currency as CurrencyCode,
    cashAccountId: account('1000'),
    shiftId: shift.id,
    drawerName: shift.drawerName,
  };
  const overShort = cashOverShortEntry({
    ...base,
    differenceMinor: input.differenceMinor,
    overShortAccountId: account('6100'),
  });
  await lockCashInTransit(tx, shift.locationId);
  // What this shift took out of cash in transit as cash in (a guest's debt paid in cash is cash in too, but not that).
  const [paidIn] = await tx
    .select({ sum: sql<string>`coalesce(sum(${journalLines.creditMinor}), 0)` })
    .from(cashMovements)
    .innerJoin(
      journalEntries,
      and(
        eq(journalEntries.businessId, shift.businessId),
        eq(journalEntries.sourceType, 'cash_movement'),
        eq(journalEntries.sourceId, sql`${cashMovements.id}::text`),
      ),
    )
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(accounts, and(eq(accounts.id, journalLines.accountId), eq(accounts.code, '1020')))
    .where(eq(cashMovements.shiftId, shift.id));
  const takings = shiftTakingsEntry({
    ...base,
    amountMinor: drawerHandover({
      countedMinor: input.countedMinor,
      floatMinor: shift.openingFloatMinor,
      inTransitMinor: await balanceOf(tx, shift.businessId, '1020', shift.locationId),
      paidInMinor: Number(paidIn?.sum ?? 0),
    }),
    transitAccountId: account('1020'),
  });
  for (const entry of [overShort, takings]) if (entry) await ledger.postInTx(tx, entry);
}
