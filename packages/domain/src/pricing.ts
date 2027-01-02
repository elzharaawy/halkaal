/**
 * Sales tax. Rates are stored in parts per million (ppm) so rates like 8.875% are exact:
 * 1_000_000 ppm = 100%, 8.875% = 88_750 ppm. All arithmetic is exact integer arithmetic (BigInt),
 * rounding half-even, so net + tax = gross to the minor unit, always.
 *
 * Menu prices are before tax: sales tax is added on top, worked out per line and then summed.
 */
export const PPM = 1_000_000;

export const percentToPpm = (percent: number): number => Math.round(percent * 10_000);
export const ppmToPercent = (ratePpm: number): number => ratePpm / 10_000;

/** "8.875%", "20%", "0%": no trailing zeros. */
export const formatRate = (ratePpm: number): string =>
  `${parseFloat(ppmToPercent(ratePpm).toFixed(4))}%`;

/** Integer division rounding half to even. */
function divRoundHalfEven(n: bigint, d: bigint): bigint {
  const negative = n < 0n !== d < 0n;
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  let q = a / b;
  const twice = (a % b) * 2n;
  if (twice > b || (twice === b && q % 2n === 1n)) q += 1n;
  return negative ? -q : q;
}

export interface TaxResult {
  /** Amount before tax (the menu price). */
  netMinor: number;
  taxMinor: number;
  /** What the customer pays for this amount: net + tax. */
  grossMinor: number;
}

/** Sales tax added on top of a net amount, rounded half-even; net + tax = gross exactly. */
export function computeTax(netMinor: number, ratePpm: number): TaxResult {
  if (!Number.isSafeInteger(netMinor)) throw new RangeError('netMinor must be an integer');
  if (!Number.isInteger(ratePpm) || ratePpm < 0)
    throw new RangeError('ratePpm must be an integer >= 0');
  const tax = Number(divRoundHalfEven(BigInt(netMinor) * BigInt(ratePpm), BigInt(PPM)));
  return { netMinor, taxMinor: tax, grossMinor: netMinor + tax };
}

/**
 * The trading day (YYYY-MM-DD) a moment belongs to for a location: the local date after
 * shifting back by the rollover hour, so with 4 the time 03:59 still counts as yesterday.
 */
export function tradingDay(at: Date, timeZone: string, rolloverHour: number): string {
  const shifted = new Date(at.getTime() - rolloverHour * 3_600_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(shifted); // en-CA formats as YYYY-MM-DD
}
