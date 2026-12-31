import {
  addDays,
  drawerChangedMessage,
  isOldDrawer,
  oldDrawerMessage,
  tradingDay,
  type CashierScreen,
  type DrawerDay,
  type HqClose,
  type Order,
  type PaymentCheckState,
  type Shift,
} from '@tably/domain';
import { conflict, PosError } from './errors';
import type { ShiftFacts } from './drawer';
import type { ShiftState } from './events';
import { zonedInstant } from './quote';
import { salesTotals, type ReportMoney } from './sales';

/** Cash control (docs/phase-10-plan.md, part 3): the rules the cloud, the Relay and a cut-off tablet share. */

export interface DayPlace {
  readonly timezone: string;
  readonly dayRolloverHour: number;
}

/** The trading day a drawer was opened on, and the moment that day ends: from then on it stops new orders. */
export function drawerDay(openedAt: string, place: DayPlace): DrawerDay {
  const day = tradingDay(new Date(openedAt), place.timezone, place.dayRolloverHour);
  const next = zonedInstant(addDays(day, 1), 0, place.timezone);
  return { day, until: new Date(next.getTime() + place.dayRolloverHour * 3_600_000).toISOString() };
}

/**
 * No new order while the drawer of an earlier trading day is open. Bills already open are changed and paid as ever, and
 * without an open drawer orders are taken as before.
 */
export function checkNewOrderDrawer(drawer: DrawerDay | null | undefined, now: Date): void {
  if (drawer && isOldDrawer(drawer, now))
    throw new PosError(409, 'OLD_SHIFT_OPEN', oldDrawerMessage(drawer.day), { day: drawer.day });
}

// ─── checking payments ──────────────────────────────────────────────────────

/** Whether a payment taken now waits to be checked. */
export const waitsForCheck = (on: boolean | undefined, perms: readonly string[]): boolean =>
  on === true && !perms.includes('payments:confirm');

/**
 * May this person say this about the payment? One confirmation ends it; a problem is reported once, and may be confirmed
 * when it is settled. Nobody checks what they took themselves.
 */
export function checkPaymentCheck(
  check: PaymentCheckState | null,
  outcome: 'confirmed' | 'problem',
  own: boolean,
): void {
  if (!check) throw conflict('NOTHING_TO_CHECK', 'This payment does not wait to be checked');
  if (own) throw new PosError(403, 'OWN_PAYMENT', 'You took this payment: somebody else checks it');
  const last = check.checks.at(-1);
  if (check.status === 'confirmed' || (check.status === 'problem' && outcome === 'problem'))
    throw conflict(
      'ALREADY_CHECKED',
      check.status === 'confirmed'
        ? `${last?.byName ?? 'Somebody'} confirmed this payment already`
        : `${last?.byName ?? 'Somebody'} reported a problem with this payment already`,
    );
}

// ─── the cashier screen ─────────────────────────────────────────────────────

/**
 * What the cashier screen shows. Its figures are the X report's: the same money since the drawer was opened, added up by
 * the same function. Hidden, no total is in the answer at all; how many payments there were is.
 */
export function cashierScreen(input: {
  /** With its cash (`shiftView(…, reveal = true)`), or null: no drawer is open. */
  shift: Shift | null;
  drawer: DrawerDay | null;
  now: Date;
  /** Payments and refunds since it was opened. */
  money: readonly ReportMoney[];
  open: readonly Order[];
  shown: boolean;
}): CashierScreen {
  const { shift, shown } = input;
  const sums = salesTotals({ paid: [], money: shift ? input.money : [], refundParts: [] });
  const hidden = (n: number) => (shown ? n : null);
  const unpaid = input.open
    .filter((o) => o.balanceMinor > 0)
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt) || a.orderNumber - b.orderNumber)
    .map((o) => ({
      orderId: o.id,
      orderNumber: o.orderNumber,
      type: o.type,
      tableName: o.tableName,
      waiterName: o.serverName ?? o.openedByName,
      covers: o.covers,
      openedAt: o.openedAt,
      billRequestedAt: o.billRequestedAt ?? null,
      totalMinor: o.totalMinor,
      paidMinor: o.paidMinor,
      balanceMinor: o.balanceMinor,
    }));
  return {
    shown,
    shift:
      shift && input.drawer
        ? {
            id: shift.id,
            drawerName: shift.drawerName,
            openedAt: shift.openedAt,
            openedByName: shift.openedByName,
            openingFloatMinor: shift.openingFloatMinor,
            day: input.drawer.day,
            old: isOldDrawer(input.drawer, input.now),
            countedAt: shift.countedAt,
            countedByName: shift.countedByName,
          }
        : null,
    payments: sums.payments.map((p) => ({
      method: p.method,
      count: p.count,
      amountMinor: hidden(p.amountMinor),
      tipMinor: hidden(p.tipMinor),
    })),
    refunds: sums.refunds.byMethod
      .filter((r) => r.count > 0)
      .map((r) => ({ method: r.method, count: r.count, amountMinor: hidden(r.amountMinor) })),
    movements: shift?.movements ?? [],
    unpaid,
    totals: shown
      ? {
          takenMinor:
            sums.payments.reduce((n, p) => n + p.amountMinor, 0) +
            sums.tipsMinor -
            sums.refunds.amountMinor,
          tipsMinor: sums.tipsMinor,
          refundedMinor: sums.refunds.amountMinor,
          paidInMinor: shift?.paidInMinor ?? 0,
          paidOutMinor: shift?.paidOutMinor ?? 0,
          expectedMinor: shift?.expectedMinor ?? 0,
          unpaidMinor: unpaid.reduce((n, o) => n + o.balanceMinor, 0),
        }
      : null,
  };
}

// ─── closing a drawer from HQ ───────────────────────────────────────────────

/** What a closing changes on the shift. */
export type ShiftClosing = Pick<
  ShiftState,
  | 'status'
  | 'countedAt'
  | 'countedByName'
  | 'expectedMinor'
  | 'countedMinor'
  | 'differenceMinor'
  | 'countDetail'
  | 'closedAt'
  | 'closedByName'
  | 'closeApprovedByName'
>;

/**
 * Close the drawer with the cash somebody counted and typed in HQ. It ends as a drawer closed on the till: counted, closed,
 * with the same figures, so the same entries are posted. It closes only while the drawer still is as that person saw it.
 * A count already made on the till stands (who counted, and its pieces) unless HQ typed another amount.
 */
export function closeFromHq(
  shift: ShiftFacts,
  /** What the drawer should hold now. */
  expectedMinor: number,
  ask: Pick<HqClose, 'countedMinor' | 'seen'>,
  byName: string,
  now: Date,
): { recounted: boolean; closing: ShiftClosing } {
  if (shift.status !== 'open')
    throw conflict(
      'SHIFT_CLOSED',
      `This drawer was closed already${shift.closedByName ? ` by ${shift.closedByName}` : ''}`,
    );
  const is = { expectedMinor, countedMinor: shift.countedAt ? shift.countedMinor : null };
  if (is.expectedMinor !== ask.seen.expectedMinor || is.countedMinor !== ask.seen.countedMinor)
    throw conflict('DRAWER_CHANGED', drawerChangedMessage(ask.seen, is));
  const at = now.toISOString();
  const recounted =
    is.countedMinor !== ask.countedMinor || shift.expectedMinor !== is.expectedMinor;
  return {
    recounted,
    closing: {
      status: 'closed',
      countedAt: recounted ? at : shift.countedAt,
      countedByName: recounted ? byName : shift.countedByName,
      expectedMinor,
      countedMinor: ask.countedMinor,
      differenceMinor: ask.countedMinor - expectedMinor,
      countDetail: recounted ? null : shift.countDetail,
      closedAt: at,
      closedByName: byName,
      closeApprovedByName: null,
    },
  };
}
