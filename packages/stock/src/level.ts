import { divRoundHalfEven } from '@tably/domain';
import { badRequest } from './errors';

/**
 * Weighted average cost, as integers (docs/phase-4-plan.md §4). A level is what one location holds of one stock
 * item: `qtyMilli` thousandths of the base unit and `valueMinor` cents. The average cost is value / quantity, worked
 * out when needed, never stored as a rounded number. All three rules return the new level and the signed movement
 * (quantity and value) that produced it, so the movements always add up to the level.
 */
export interface StockLevel {
  readonly qtyMilli: number;
  readonly valueMinor: number;
}

/** A signed change to a level. Receipts are positive, issues negative. */
export interface StockDelta {
  readonly qtyMilli: number;
  readonly valueMinor: number;
}

export interface StockStep {
  readonly level: StockLevel;
  readonly movement: StockDelta;
}

export const EMPTY_LEVEL: StockLevel = { qtyMilli: 0, valueMinor: 0 };

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
const safe = (v: bigint, what: string): number => {
  if (v > MAX || v < -MAX) throw badRequest('TOO_LARGE', `${what} is too large`);
  return Number(v);
};
const isInt = (n: number) => Number.isSafeInteger(n);

/** Goods come in: quantity and what they cost in total (tax and fees already spread into it). */
export function receive(
  level: StockLevel,
  input: { qtyMilli: number; valueMinor: number },
): StockStep {
  if (!isInt(input.qtyMilli) || input.qtyMilli <= 0)
    throw badRequest('INVALID_QUANTITY', 'A receipt needs a positive quantity');
  if (!isInt(input.valueMinor) || input.valueMinor < 0)
    throw badRequest('INVALID_VALUE', 'A receipt needs a value of zero or more');
  return {
    level: {
      qtyMilli: safe(BigInt(level.qtyMilli) + BigInt(input.qtyMilli), 'Quantity'),
      valueMinor: safe(BigInt(level.valueMinor) + BigInt(input.valueMinor), 'Value'),
    },
    movement: { qtyMilli: input.qtyMilli, valueMinor: input.valueMinor },
  };
}

/**
 * Stock goes out (a sale, waste, a count loss). It takes its share of the value at the average cost, rounded
 * half-even, and **an issue that empties the stock takes exactly what is left**, so nothing is lost or invented and the
 * value never goes below zero. Stock may go negative (a sale is never refused for stock, decision 3): the part beyond
 * what was on hand has no cost, so issuing from a level at or below zero takes no value.
 *
 * A receipt into a deficit keeps its whole value in the level (the books agree with it): the cost of the units that
 * were already sold is not moved to cost of sales here. Posting that is part of deduction on sale (slice 5).
 */
export function issue(level: StockLevel, qtyMilli: number): StockStep {
  if (!isInt(qtyMilli) || qtyMilli <= 0)
    throw badRequest('INVALID_QUANTITY', 'An issue needs a positive quantity');
  const newQty = safe(BigInt(level.qtyMilli) - BigInt(qtyMilli), 'Quantity');
  let taken: number;
  if (level.qtyMilli <= 0) taken = 0;
  else if (qtyMilli >= level.qtyMilli) taken = level.valueMinor;
  else
    taken = safe(
      divRoundHalfEven(BigInt(level.valueMinor) * BigInt(qtyMilli), BigInt(level.qtyMilli)),
      'Value',
    );
  return {
    level: { qtyMilli: newQty, valueMinor: level.valueMinor - taken },
    movement: { qtyMilli: -qtyMilli, valueMinor: taken === 0 ? 0 : -taken },
  };
}

/**
 * Make the level hold what was counted. Less than expected is an issue at the average cost; more is a gain valued
 * at the average cost, or at `gainValueMinor` when there is no cost to use (nothing on hand, or stock below zero).
 */
export function adjustTo(
  level: StockLevel,
  countedMilli: number,
  options: { gainValueMinor?: number } = {},
): StockStep {
  if (!isInt(countedMilli) || countedMilli < 0)
    throw badRequest('INVALID_QUANTITY', 'A count cannot be negative');
  const diff = BigInt(countedMilli) - BigInt(level.qtyMilli);
  if (diff === 0n) return { level, movement: { qtyMilli: 0, valueMinor: 0 } };
  if (diff < 0n) return issue(level, safe(-diff, 'Quantity'));
  const gainQty = safe(diff, 'Quantity');
  let gainValue: number;
  if (level.qtyMilli > 0 && level.valueMinor > 0)
    gainValue = safe(
      divRoundHalfEven(BigInt(level.valueMinor) * diff, BigInt(level.qtyMilli)),
      'Value',
    );
  else gainValue = options.gainValueMinor ?? 0;
  if (!isInt(gainValue) || gainValue < 0)
    throw badRequest('INVALID_VALUE', 'A gain needs a value of zero or more');
  return {
    level: {
      qtyMilli: countedMilli,
      valueMinor: safe(BigInt(level.valueMinor) + BigInt(gainValue), 'Value'),
    },
    movement: { qtyMilli: gainQty, valueMinor: gainValue },
  };
}

/**
 * Make the level exactly what a first count found, quantity and value: the movement is the difference from what was
 * there before (deliveries received before go-live), which may go either way, and may be value only.
 */
export function setTo(
  level: StockLevel,
  counted: { qtyMilli: number; valueMinor: number },
): StockStep {
  if (!isInt(counted.qtyMilli) || counted.qtyMilli < 0)
    throw badRequest('INVALID_QUANTITY', 'A count cannot be negative');
  if (!isInt(counted.valueMinor) || counted.valueMinor < 0)
    throw badRequest('INVALID_VALUE', 'Counted stock needs a value of zero or more');
  return {
    level: { qtyMilli: counted.qtyMilli, valueMinor: counted.valueMinor },
    movement: {
      qtyMilli: safe(BigInt(counted.qtyMilli) - BigInt(level.qtyMilli), 'Quantity'),
      valueMinor: safe(BigInt(counted.valueMinor) - BigInt(level.valueMinor), 'Value'),
    },
  };
}

/** The average cost in cents per whole base unit, as a decimal number for display only (never stored). */
export function averageCostMinor(level: StockLevel): number | null {
  if (level.qtyMilli <= 0) return null;
  return (level.valueMinor * 1000) / level.qtyMilli;
}

/**
 * A receipt into a deficit (more was sold than was there, so those sales took no value): the part of the receipt
 * that covers the units already sold is their cost, and moves out to cost of sales. Called with the level before the
 * receipt, the level after it and what was received; returns the step that takes that value out (quantity stays,
 * it left with the sales), or null when there was no deficit or nothing to move.
 */
export function settleShortfall(
  before: StockLevel,
  after: StockLevel,
  received: { qtyMilli: number; valueMinor: number },
): StockStep | null {
  if (before.qtyMilli >= 0 || received.qtyMilli <= 0 || received.valueMinor <= 0) return null;
  const covered = Math.min(-before.qtyMilli, received.qtyMilli);
  const value =
    covered === received.qtyMilli
      ? received.valueMinor
      : safe(
          divRoundHalfEven(
            BigInt(received.valueMinor) * BigInt(covered),
            BigInt(received.qtyMilli),
          ),
          'Value',
        );
  if (value === 0) return null;
  return {
    level: { qtyMilli: after.qtyMilli, valueMinor: after.valueMinor - value },
    movement: { qtyMilli: 0, valueMinor: -value },
  };
}

/**
 * Move a level by a counted difference (a regular count, docs/phase-4-plan.md slice 7): the count says there are
 * `deltaMilli` more (or fewer) than expected when it was submitted. Applying the difference, not the counted total,
 * keeps what was sold between submitting and posting. A loss is an issue at the average cost; a gain is valued at the
 * average cost, or at `gainValueMinor` when there is none (nothing on hand, or stock below zero).
 */
export function adjustBy(
  level: StockLevel,
  deltaMilli: number,
  options: { gainValueMinor?: number } = {},
): StockStep {
  if (!isInt(deltaMilli))
    throw badRequest('INVALID_QUANTITY', 'A difference must be whole milli units');
  if (deltaMilli === 0) return { level, movement: { qtyMilli: 0, valueMinor: 0 } };
  if (deltaMilli < 0) return issue(level, -deltaMilli);
  const value =
    level.qtyMilli > 0 && level.valueMinor > 0
      ? safe(
          divRoundHalfEven(BigInt(level.valueMinor) * BigInt(deltaMilli), BigInt(level.qtyMilli)),
          'Value',
        )
      : (options.gainValueMinor ?? 0);
  return receive(level, { qtyMilli: deltaMilli, valueMinor: value });
}

/**
 * Part of an earlier issue comes back (stock returned after a refund, a sale re-run with a smaller recipe): it comes
 * back at the value it left with, `takenValue × qty / takenQty` half-even, and all of it when everything comes back.
 */
export function giveBack(
  level: StockLevel,
  qtyMilli: number,
  taken: { qtyMilli: number; valueMinor: number },
): StockStep {
  if (!isInt(qtyMilli) || qtyMilli <= 0 || qtyMilli > taken.qtyMilli)
    throw badRequest('INVALID_QUANTITY', 'More is coming back than was taken');
  const value =
    qtyMilli === taken.qtyMilli
      ? taken.valueMinor
      : safe(
          divRoundHalfEven(BigInt(taken.valueMinor) * BigInt(qtyMilli), BigInt(taken.qtyMilli)),
          'Value',
        );
  return receive(level, { qtyMilli, valueMinor: value });
}
