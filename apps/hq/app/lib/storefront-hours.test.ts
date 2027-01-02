import { describe, expect, it } from 'vitest';
import { endsNextDay, hoursRows, readHours } from './storefront-hours';

const form = (rows: [number, string, string][], extra: Record<string, string[]> = {}) => {
  const f = new FormData();
  for (const [d, o, c] of rows) {
    f.append('periodWeekday', String(d));
    f.append('periodOpens', o);
    f.append('periodCloses', c);
  }
  for (const [k, vs] of Object.entries(extra)) for (const v of vs) f.append(k, v);
  return f;
};

describe('storefront hours editor', () => {
  it('reads several periods a day and periods past midnight', () => {
    expect(
      readHours(
        form(
          [
            [1, '11:30', '15:00'],
            [1, '17:00', '22:00'],
            [2, '', ''],
            [5, '18:00', '02:00'],
            [0, '00:00', '24:00'],
          ],
          { closedDay: ['2099-12-31'], addClosedDay: ['2099-12-25'] },
        ),
      ),
    ).toEqual({
      weekly: [
        { weekday: 1, opensMinute: 690, closesMinute: 900 },
        { weekday: 1, opensMinute: 1020, closesMinute: 1320 },
        { weekday: 5, opensMinute: 1080, closesMinute: 1560 },
        { weekday: 0, opensMinute: 0, closesMinute: 1440 },
      ],
      closedDays: ['2099-12-25', '2099-12-31'],
    });
  });

  it('names the day of an unreadable time and the periods that overlap', () => {
    expect(readHours(form([[3, '11:30', '']]))).toMatch(/^Check Wednesday/);
    expect(readHours(form([[3, 'noon', '15:00']]))).toMatch(/^Check Wednesday/);
    expect(
      readHours(
        form([
          [1, '11:30', '15:00'],
          [1, '14:00', '18:00'],
        ]),
      ),
    ).toBe('Monday 11:30 – 15:00 overlaps Monday 14:00 – 18:00');
    expect(
      readHours(
        form([
          [6, '20:00', '03:00'],
          [0, '02:00', '10:00'],
        ]),
      ),
    ).toBe('Saturday 20:00 – 03:00 overlaps Sunday 02:00 – 10:00');
  });

  it('shows saved periods in day order with a blank row for a closed day', () => {
    const rows = hoursRows([
      { weekday: 1, opensMinute: 1020, closesMinute: 1320 },
      { weekday: 1, opensMinute: 690, closesMinute: 900 },
      { weekday: 5, opensMinute: 1080, closesMinute: 1560 },
    ]);
    expect(rows.map((r) => [r.weekday, r.opens, r.closes])).toEqual([
      [1, '11:30', '15:00'],
      [1, '17:00', '22:00'],
      [2, '', ''],
      [3, '', ''],
      [4, '', ''],
      [5, '18:00', '02:00'],
      [6, '', ''],
      [0, '', ''],
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(endsNextDay({ opens: '18:00', closes: '02:00' })).toBe(true);
    expect(endsNextDay({ opens: '11:00', closes: '24:00' })).toBe(false);
  });
});
