/**
 * Money is always an integer number of minor units (pence for GBP). Never use floats for money.
 * Amounts are JS numbers checked with Number.isSafeInteger (±9 quadrillion pence), stored as BIGINT.
 */
export const CURRENCIES = {
  GBP: { code: 'GBP', minorUnits: 2, locale: 'en-GB' },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;
export const DEFAULT_CURRENCY: CurrencyCode = 'GBP';

export interface Money {
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
}

export class MoneyError extends Error {
  override name = 'MoneyError';
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && Object.hasOwn(CURRENCIES, value);
}

export function assertMinorUnits(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new MoneyError(`Amount must be a safe integer of minor units, got ${amountMinor}`);
  }
}

export function money(amountMinor: number, currency: CurrencyCode = DEFAULT_CURRENCY): Money {
  assertMinorUnits(amountMinor);
  if (!isCurrencyCode(currency)) throw new MoneyError(`Unsupported currency ${String(currency)}`);
  return Object.freeze({ amountMinor, currency });
}

export const zero = (currency: CurrencyCode = DEFAULT_CURRENCY): Money => money(0, currency);

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

export function add(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function negate(a: Money): Money {
  return money(a.amountMinor === 0 ? 0 : -a.amountMinor, a.currency);
}

export function sum(items: readonly Money[], currency: CurrencyCode = DEFAULT_CURRENCY): Money {
  return items.reduce((acc, m) => add(acc, m), zero(currency));
}

export function isZero(a: Money): boolean {
  return a.amountMinor === 0;
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.amountMinor === b.amountMinor;
}

/** Round half to even (banker's rounding) — avoids systematic bias when rounding many values. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  const EPS = 1e-9;
  if (diff > 0.5 + EPS) return floor + 1;
  if (diff < 0.5 - EPS) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Multiply by a factor (e.g. quantity or rate), rounding half-even to whole minor units. */
export function multiply(a: Money, factor: number): Money {
  if (!Number.isFinite(factor)) throw new MoneyError(`Invalid factor ${factor}`);
  const result = roundHalfEven(a.amountMinor * factor);
  return money(result === 0 ? 0 : result, a.currency);
}

/**
 * Split an amount by ratios without losing or creating a penny (largest remainder method).
 * allocate(money(100), [1, 1, 1]) -> 34, 33, 33.
 */
export function allocate(a: Money, ratios: readonly number[]): Money[] {
  if (ratios.length === 0) throw new MoneyError('allocate needs at least one ratio');
  if (ratios.some((r) => !Number.isFinite(r) || r < 0)) {
    throw new MoneyError('Ratios must be finite and non-negative');
  }
  const total = ratios.reduce((s, r) => s + r, 0);
  if (total <= 0) throw new MoneyError('Ratios must sum to more than zero');

  const sign = a.amountMinor < 0 ? -1 : 1;
  const amount = Math.abs(a.amountMinor);
  const exact = ratios.map((r) => (amount * r) / total);
  const shares = exact.map((x) => Math.floor(x));
  let remainder = amount - shares.reduce((s, x) => s + x, 0);

  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((p, q) => q.frac - p.frac || p.i - q.i);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) {
    const idx = order[k]!.i;
    shares[idx] = shares[idx]! + 1;
  }
  return shares.map((s) => money(s === 0 ? 0 : sign * s, a.currency));
}

export function format(a: Money): string {
  const { minorUnits, locale } = CURRENCIES[a.currency];
  return new Intl.NumberFormat(locale, { style: 'currency', currency: a.currency }).format(
    a.amountMinor / 10 ** minorUnits,
  );
}
