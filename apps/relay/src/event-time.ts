import type { FastifyRequest } from 'fastify';

/** A tablet that was cut off sends what it did hours later; further back than this the Relay's own time is used. */
export const MAX_BACKDATE_MS = 7 * 24 * 3_600_000;

export const OCCURRED_AT_HEADER = 'x-occurred-at';
export const TABLET_TIME_HEADER = 'x-tablet-time';

/**
 * When a change happened, and when this Relay heard of it.
 *
 * A change made on a tablet while the Relay was out of reach is sent later with the tablet's own time (`x-occurred-at`)
 * and the tablet's clock when it sent it (`x-tablet-time`). The difference between that and the Relay's clock is the
 * tablet's clock error, taken off the time of the change so the two clocks need not agree. The result never lies in
 * the future and never further back than `MAX_BACKDATE_MS`. Without the headers, the change happened now.
 *
 * `at` is the event time (order times, kitchen tickets, trading day); `receivedAt` is kept alongside it.
 */
export function eventTime(
  req: Pick<FastifyRequest, 'headers'>,
  now: Date = new Date(),
): { at: Date; receivedAt: Date } {
  const header = (name: string) => {
    const v = req.headers[name];
    return Date.parse(Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));
  };
  const occurred = header(OCCURRED_AT_HEADER);
  const sent = header(TABLET_TIME_HEADER);
  if (!Number.isFinite(occurred) || !Number.isFinite(sent)) return { at: now, receivedAt: now };
  const corrected = occurred + (now.getTime() - sent);
  const at = Math.min(now.getTime(), Math.max(now.getTime() - MAX_BACKDATE_MS, corrected));
  return { at: new Date(at), receivedAt: now };
}
