import { describe, expect, it } from 'vitest';
import { loginRequestSchema, pinSchema } from './schemas';
import { relaySyncState } from './relay-schemas';

describe('schemas', () => {
  it('normalises email to lower case', () => {
    const parsed = loginRequestSchema.parse({ email: 'Owner@Harbour.TEST', password: 'x' });
    expect(parsed.email).toBe('owner@harbour.test');
  });

  it('validates PINs', () => {
    expect(pinSchema.safeParse('1234').success).toBe(true);
    expect(pinSchema.safeParse('123456').success).toBe(true);
    expect(pinSchema.safeParse('123').success).toBe(false);
    expect(pinSchema.safeParse('12a4').success).toBe(false);
  });
});

describe('relaySyncState', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const seen = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
  it('says what HQ should show for a Relay', () => {
    expect(relaySyncState({ lastSeenAt: seen(12), queuePending: 0, held: 0 }, now)).toBe('synced');
    expect(relaySyncState({ lastSeenAt: seen(12), queuePending: 6, held: 0 }, now)).toBe('pending');
    expect(relaySyncState({ lastSeenAt: seen(121), queuePending: 0, held: 0 }, now)).toBe(
      'offline',
    );
    expect(relaySyncState({ lastSeenAt: null, queuePending: 0, held: 0 }, now)).toBe('offline');
    // Quarantined events need a person, online or not.
    expect(relaySyncState({ lastSeenAt: seen(121), queuePending: 38, held: 1 }, now)).toBe(
      'attention',
    );
  });
});
