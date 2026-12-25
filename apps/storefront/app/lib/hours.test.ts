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

  it('shows periods past midnight, today and still running from yesterday', () => {
    const late = {
      timezone: 'America/New_York',
      weekly: [
        { weekday: 5, opensMinute: 18 * 60, closesMinute: 26 * 60 },
        { weekday: 6, opensMinute: 11 * 60, closesMinute: 15 * 60 },
      ],
      closedDays: [],
    };
    // Friday 2026-12-25 20:00 local.
    expect(todayLabel(late, new Date('2026-12-26T01:00:00Z'))).toBe('Open today 18:00 – 02:00');
    // Saturday 00:30 local: Friday's period still runs.
    expect(todayLabel(late, new Date('2026-12-26T05:30:00Z'))).toBe(
      'Open now until 02:00 · today 11:00 – 15:00',
    );
    // Saturday 03:00: it has ended.
    expect(todayLabel(late, new Date('2026-12-26T08:00:00Z'))).toBe('Open today 11:00 – 15:00');
    // A closed Friday has no late period on Saturday morning.
    expect(
      todayLabel({ ...late, closedDays: ['2026-12-25'] }, new Date('2026-12-26T05:30:00Z')),
    ).toBe('Open today 11:00 – 15:00');
  });
});
