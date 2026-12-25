import { describe, expect, it } from 'vitest';
import { eventTime, MAX_BACKDATE_MS } from '../src/event-time';

const now = new Date('2026-03-01T12:00:00.000Z');
const at = (iso: string) => new Date(iso).toISOString();
const headers = (occurred?: string, sent?: string) => ({
  headers: {
    ...(occurred ? { 'x-occurred-at': occurred } : {}),
    ...(sent ? { 'x-tablet-time': sent } : {}),
  },
});

describe('event time of a change', () => {
  it('is now for a change made while the Relay was reachable', () => {
    expect(eventTime(headers(), now)).toEqual({ at: now, receivedAt: now });
    // One header without the other (or rubbish) cannot be corrected: now.
    expect(eventTime(headers('2026-03-01T11:00:00Z'), now).at).toEqual(now);
    expect(eventTime(headers('later', 'sooner'), now).at).toEqual(now);
  });

  it('keeps the tablet’s own time of a change made offline, the Relay’s receive time alongside', () => {
    // Made two hours ago, sent now: the clocks agree.
    const t = eventTime(headers('2026-03-01T10:00:00Z', '2026-03-01T12:00:00Z'), now);
    expect(t.at.toISOString()).toBe(at('2026-03-01T10:00:00Z'));
    expect(t.receivedAt).toEqual(now);
  });

  it('takes the tablet’s clock error off: a tablet an hour fast, or ten minutes slow', () => {
    // Fast: it says 13:00 when it is 12:00; a change it dates 12:10 happened 11:10 by the Relay's clock.
    expect(
      eventTime(headers('2026-03-01T12:10:00Z', '2026-03-01T13:00:00Z'), now).at.toISOString(),
    ).toBe(at('2026-03-01T11:10:00Z'));
    // Slow: it says 11:50 at 12:00; dated 11:30 is 11:40.
    expect(
      eventTime(headers('2026-03-01T11:30:00Z', '2026-03-01T11:50:00Z'), now).at.toISOString(),
    ).toBe(at('2026-03-01T11:40:00Z'));
  });

  it('never lies in the future, and never goes back further than a week', () => {
    expect(eventTime(headers('2026-03-01T13:00:00Z', '2026-03-01T12:00:00Z'), now).at).toEqual(now);
    const old = eventTime(headers('2026-01-01T00:00:00Z', '2026-03-01T12:00:00Z'), now);
    expect(old.at.getTime()).toBe(now.getTime() - MAX_BACKDATE_MS);
  });
});
