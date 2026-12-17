import { roundHalfEven } from './money';

/**
 * Prices include VAT. Split a gross amount into net and VAT for a rate in basis points
 * (2000 = 20%). Net is rounded half-even, VAT is the remainder, so net + vat === gross always.
 */
export function splitVat(
  grossMinor: number,
  rateBps: number,
): { netMinor: number; vatMinor: number } {
  if (!Number.isInteger(grossMinor)) throw new RangeError('grossMinor must be an integer');
  if (!Number.isInteger(rateBps) || rateBps < 0) throw new RangeError('rateBps must be >= 0');
  const net = roundHalfEven((grossMinor * 10_000) / (10_000 + rateBps));
  const netMinor = net === 0 ? 0 : net;
  return { netMinor, vatMinor: grossMinor - netMinor };
}

/**
 * The trading day (YYYY-MM-DD) a moment belongs to for a location: the local date after
 * shifting back by the rollover hour, so with 4 the time 03:59 still counts as yesterday.
 */
export function tradingDay(at: Date, timeZone: string, rolloverHour: number): string {
  const shifted = new Date(at.getTime() - rolloverHour * 3_600_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(shifted);
  return parts; // en-CA formats as YYYY-MM-DD
}
