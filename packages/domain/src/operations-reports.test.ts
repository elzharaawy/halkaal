import { describe, expect, it } from 'vitest';
import {
  coversSummary,
  kitchenSummary,
  percentile,
  ticketStats,
  type ReportTicket,
} from './operations-reports';

describe('kitchen times', () => {
  it('takes the nearest-rank percentile', () => {
    expect(percentile([], 90)).toBe(0);
    expect(percentile([5], 90)).toBe(5);
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(ten, 90)).toBe(9);
    expect(percentile(ten, 100)).toBe(10);
    expect(percentile([...ten, 11], 90)).toBe(10);
  });

  it('counts late tickets from 15 minutes and averages to the second', () => {
    expect(ticketStats([60, 120, 15 * 60, 15 * 60 - 1])).toEqual({
      tickets: 4,
      averageSeconds: Math.round((60 + 120 + 900 + 899) / 4),
      p90Seconds: 900,
      late: 1,
    });
  });

  it('groups by station, finds each station’s slowest hour and the late peak', () => {
    const t = (stationId: string | null, seconds: number, weekday: number, hour: number) =>
      ({
        stationId,
        stationName: stationId ?? 'No station',
        seconds,
        weekday,
        hour,
      }) satisfies ReportTicket;
    const tickets = [
      t('oven', 300, 5, 20),
      t('oven', 1000, 5, 20),
      t('oven', 1100, 5, 20),
      t('oven', 200, 6, 12),
      t('oven', 200, 6, 12),
      t('oven', 200, 6, 12),
      t(null, 100, 1, 13),
    ];
    const k = kitchenSummary(tickets);
    expect(k.all.tickets).toBe(7);
    expect(k.all.late).toBe(2);
    expect(k.latePeak).toEqual({ weekday: 5, hour: 20 });
    expect(k.stations[0]).toMatchObject({
      stationId: 'oven',
      tickets: 6,
      late: 2,
      slowest: { weekday: 5, hour: 20 },
    });
    // fewer than 3 tickets in every slot: no slowest hour
    expect(k.stations[1]).toMatchObject({ stationId: null, tickets: 1, slowest: null });
    expect(k.byHour.map((h) => h.hour)).toEqual([12, 13, 20]);
  });
});

describe('covers and table turns', () => {
  it('adds up covers, time at the table and turns per table per day with sales', () => {
    const bills = [
      { day: '2026-12-01', covers: 2, table: true, seconds: 3600, hour: 19 },
      { day: '2026-12-01', covers: 4, table: true, seconds: 5400, hour: 20 },
      { day: '2026-12-02', covers: 1, table: false, seconds: 300, hour: 12 },
      { day: '2026-12-02', covers: 3, table: true, seconds: 2700, hour: 19 },
    ];
    const c = coversSummary(bills, ['2026-12-01', '2026-12-02', '2026-12-03'], 2);
    expect(c).toMatchObject({
      orders: 4,
      covers: 10,
      tableOrders: 3,
      coversPerOrder: 2.5,
      averageTableSeconds: 3900,
      tables: 2,
      // 3 bills at a table / (2 tables × 2 days with sales)
      turnsPerTableDay: 0.8,
    });
    expect(c.byDay[2]).toEqual({
      day: '2026-12-03',
      orders: 0,
      covers: 0,
      tableOrders: 0,
      averageTableSeconds: null,
    });
    expect(c.byHour).toEqual([
      { hour: 12, covers: 1 },
      { hour: 19, covers: 5 },
      { hour: 20, covers: 4 },
    ]);
    expect(coversSummary([], ['2026-12-01'], 0)).toMatchObject({
      coversPerOrder: 0,
      averageTableSeconds: null,
      turnsPerTableDay: 0,
    });
  });
});
