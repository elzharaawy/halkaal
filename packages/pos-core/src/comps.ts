import { chargedQuantity, type LineComp, type Order, type OrderLine } from '@tably/domain';
import { badRequest, conflict } from './errors';

/*
 * Giving things free (complimentary). A free item stays on the bill at $0.00: it was made and served, so it is not a
 * void, and stock still goes down. Nothing is charged for it, so it carries no sales tax and is in no sales figure.
 */

type CompLine = Pick<OrderLine, 'id' | 'name' | 'status' | 'quantity' | 'comps'>;

export interface CompPlan {
  /** The lines that change, with all their comps after it. */
  readonly lines: readonly { lineId: string; comps: LineComp[] }[];
  /** The whole bill was given free: nothing is left to pay, so it closes. */
  readonly closes: boolean;
}

/**
 * Give items free, or the whole bill when `wanted` is left out. Only what went to the kitchen can be given (a new item
 * is simply removed), and never more than is still charged for. A bill with payments keeps them: its items can be
 * given one by one down to what was paid (`checkNotBelowPaid`), not the bill as a whole.
 */
export function planComp(
  order: { lines: readonly CompLine[]; hasPayments: boolean },
  wanted: readonly { lineId: string; quantity: number }[] | undefined,
  given: Omit<LineComp, 'quantity'>,
): CompPlan {
  const live = order.lines.filter((l) => l.status !== 'void');
  if (!wanted) {
    if (live.some((l) => l.status === 'pending'))
      throw conflict('UNSENT_ITEMS', 'Send or remove the new items before giving the bill free');
    if (order.hasPayments)
      throw conflict(
        'HAS_PAYMENTS',
        'This bill has payments: give single items free, or pay it and refund',
      );
  }
  const items =
    wanted ??
    live
      .filter((l) => chargedQuantity(l) > 0)
      .map((l) => ({ lineId: l.id, quantity: chargedQuantity(l) }));
  if (items.length === 0) throw conflict('NOTHING_TO_COMP', 'There is nothing left to give free');
  if (new Set(items.map((w) => w.lineId)).size !== items.length)
    throw badRequest('DUPLICATE_LINE', 'List each line once');
  const lines = items.map((w) => {
    const line = order.lines.find((l) => l.id === w.lineId);
    if (!line) throw badRequest('UNKNOWN_LINE', 'That item is not on this bill');
    if (line.status === 'void') throw conflict('LINE_VOID', 'That line is void');
    if (line.status === 'pending')
      throw conflict('LINE_PENDING', 'Send the item to the kitchen before giving it free');
    const left = chargedQuantity(line);
    if (w.quantity > left)
      throw conflict(
        'ALREADY_COMPED',
        left === 0 ? `${line.name} is already free` : `Only ${left} × ${line.name} can be given`,
      );
    return { lineId: line.id, comps: [...(line.comps ?? []), { ...given, quantity: w.quantity }] };
  });
  return { lines, closes: !wanted };
}

/** Charging for a line again: it must have been given free. */
export function checkUncomp(line: CompLine): void {
  if (line.status === 'void') throw conflict('LINE_VOID', 'That line is void');
  if (chargedQuantity(line) === line.quantity)
    throw conflict('NOT_COMPED', 'That item is already charged for');
}

/** Closing a bill without a payment: something on it, all of it sent, and nothing left to pay. */
export function checkCloseFree(order: Order): void {
  if (order.pendingCount > 0)
    throw conflict('UNSENT_ITEMS', 'Send or remove the new items before closing the bill');
  if (!order.lines.some((l) => l.status !== 'void'))
    throw conflict('EMPTY_BILL', 'There is nothing on this bill: cancel it instead');
  if (order.balanceMinor !== 0)
    throw conflict('NOT_PAID', 'There is still something to pay on this bill');
}

/** What was given free on a bill, one row per gift, at menu price before tax. */
export const compsOf = <
  L extends Pick<OrderLine, 'name' | 'unitPriceMinor' | 'comps'> & { status: string },
>(
  lines: readonly L[],
) =>
  lines
    .filter((l) => l.status !== 'void')
    .flatMap((l) =>
      (l.comps ?? []).map((c) => ({
        ...c,
        line: l,
        name: l.name,
        amountMinor: l.unitPriceMinor * c.quantity,
      })),
    );
