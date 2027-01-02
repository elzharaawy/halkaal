import type { Dashboard } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import {
  axisStep,
  comparedWith,
  comparisonNote,
  hourPoints,
  noSales,
  setupProgress,
  venueTime,
} from './dashboard';

const hours = (...rows: [number, number][]) => rows.map(([hour, netMinor]) => ({ hour, netMinor }));
const figures = { netMinor: 0, orders: 0, covers: 0, averageOrderMinor: 0, byHour: hours() };
const base = {
  range: 'today',
  from: '2026-12-17',
  to: '2026-12-17',
  dayRolloverHour: 4,
  nowHour: 14,
  offline: [],
  day: null,
  sales: {
    everSold: true,
    current: { ...figures },
    previous: {
      ...figures,
      from: '2026-12-10',
      to: '2026-12-10',
      partial: true,
      upTo: '14:06',
      fullByHour: hours(),
    },
    trend: [],
    topItems: [],
  },
} as unknown as Dashboard;
const previous = base.sales!.previous;
const silent = [{ locationId: 'x', name: 'Soho', timezone: 'UTC', lastSyncAt: null }];

describe('the comparison in words', () => {
  it('names the days and how far they count', () => {
    expect(comparedWith(base, previous)).toBe('last Thursday');
    expect(comparisonNote(base, previous)).toBe('Compared with last Thursday, up to 14:06.');
    expect(comparisonNote({ ...base, offline: silent }, { ...previous, upTo: '12:07' })).toBe(
      'Compared with last Thursday, up to 12:07, when the Relay last synced.',
    );
    expect(comparisonNote(base, { ...previous, upTo: null })).toBe(
      "Compared with last Thursday, up to the same time on each location's clock.",
    );
    expect(
      comparisonNote(
        { ...base, range: 'week', from: '2026-12-11' },
        { ...previous, from: '2026-12-04' },
      ),
    ).toBe('Compared with Dec 4 to Dec 10, the same weekdays, up to 14:06 on the last day.');
    expect(
      comparisonNote(
        { ...base, range: 'week', from: '2026-12-11', offline: silent },
        { ...previous, from: '2026-12-04' },
      ),
    ).toMatch(/up to 14:06 on the last day, when the Relay last synced\.$/);
    expect(comparisonNote({ ...base, range: 'custom' }, { ...previous, partial: false })).toBe(
      'Compared with Dec 10.',
    );
  });

  it("says when a Relay last synced on the venue's clock", () => {
    const now = '2026-12-17T19:06:00Z';
    expect(venueTime('2026-12-17T17:07:00Z', now, 'America/New_York')).toBe('today at 12:07');
    expect(venueTime('2026-12-17T04:10:00Z', now, 'America/New_York')).toBe('Dec 16 at 23:10');
  });
});

describe('why there are no sales', () => {
  it('tells a new business, a closed day and a quiet one apart', () => {
    const with_ = (patch: object) => noSales({ ...base, ...patch } as Dashboard);
    expect(with_({ sales: { ...base.sales, everSold: false } })!.title).toBe('No sales yet');
    const closed = {
      state: 'closed',
      next: { day: '2026-12-18', minute: 720 },
      firstOrderAt: null,
    };
    expect(with_({ day: closed })).toEqual({
      title: 'Closed today',
      text: 'By your opening hours, you open next on Friday at 12:00.',
    });
    expect(with_({})!.title).toBe('No sales yet today');
    expect(with_({ range: 'week' })!.title).toBe('No sales on these days');
    // Sales on a day the hours call closed are still shown.
    const sold = { ...base.sales, current: { ...figures, orders: 1, netMinor: 500 } };
    expect(with_({ day: closed, sales: sold })).toBeNull();
  });
});

describe('the chart', () => {
  it('runs in the order of the trading day and keeps later hours apart from the comparison', () => {
    const points = hourPoints({
      ...base,
      sales: {
        ...base.sales!,
        current: { ...figures, byHour: hours([12, 900], [14, 100]) },
        previous: {
          ...previous,
          byHour: hours([13, 800], [14, 50]),
          fullByHour: hours([0, 70], [13, 800], [14, 400], [20, 600]),
        },
      },
    });
    expect(points.map((p) => p.hour)).toEqual([
      8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0,
    ]);
    expect(points.find((p) => p.hour === 14)).toEqual({
      hour: 14,
      now: 100,
      before: 50,
      later: null,
    });
    expect(points.find((p) => p.hour === 20)).toMatchObject({ before: 0, later: 600 });
    expect(points.at(-1)).toMatchObject({ hour: 0, later: 70 });
  });

  it('has round amounts on its axis', () => {
    expect([0, 390, 150_000, 200_100].map(axisStep)).toEqual([100, 100, 50_000, 100_000]);
  });
});

it('counts the steps that matter', () => {
  expect(
    setupProgress([
      { key: 'location', optional: false, done: true },
      { key: 'tables', optional: true, done: true },
      { key: 'sale', optional: false, done: false },
    ]),
  ).toEqual({ done: 1, total: 2 });
});
