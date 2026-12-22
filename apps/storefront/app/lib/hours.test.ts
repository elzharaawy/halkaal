import { describe, expect, it } from 'vitest';
import { localNow, todayLabel } from './hours';

const store = {
  timezone: 'America/New_York',
  weekly: [
    { weekday: 2, opensMinute: 17 * 60, closesMinute: 22 * 60 },
    { weekday: 2, opensMinute: 11 * 60 + 30, closesMinute: 15 * 60 },
  ],
  closedDays: ['2026-12-29'],
};

describe('storefront hours', () => {
  it('reads the local time in the storefront time zone', () => {
    // 2026-12-22 15:00 UTC = 10:00 Tuesday in New York.
    expect(localNow('America/New_York', new Date('2026-12-22T15:00:00Z'))).toEqual({
      weekday: 2,
      date: '2026-12-22',
      minute: 600,
    });
  });

  it('labels today, closed days and the time after closing', () => {
    expect(todayLabel(store, new Date('2026-12-22T15:00:00Z'))).toBe(
      'Open today 11:30 – 15:00, 17:00 – 22:00',
    );
    expect(todayLabel(store, new Date('2026-12-23T04:00:00Z'))).toBe(
      'Closed now · today 11:30 – 15:00, 17:00 – 22:00',
    );
    expect(todayLabel(store, new Date('2026-12-29T15:00:00Z'))).toBe('Closed today');
    expect(todayLabel(store, new Date('2026-12-23T15:00:00Z'))).toBe('Closed today');
  });
});
