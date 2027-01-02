import { describe, expect, it } from 'vitest';
import { tableOrdersTables } from './report-csv';
import { csvRows } from './report-table';
import {
  answerTime,
  TABLE_CODE_PATTERN,
  tableOrdersSummary,
  type TableOrdersReport,
} from './table-orders';

const row = (over: Partial<TableOrdersReport['rows'][number]>) => ({
  id: 'x',
  at: '2026-12-28T19:00:00Z',
  timezone: 'America/New_York',
  locationName: 'Camden High St',
  tableName: '7',
  items: '1 × Tiramisu',
  totalMinor: 980,
  status: 'accepted' as const,
  rejectReason: null,
  byName: 'Marco Rossi',
  seconds: 58,
  orderId: null,
  orderNumber: null,
  billMissing: false,
  ...over,
});

describe('the table orders report', () => {
  it('counts each answer once and times only what was accepted', () => {
    const s = tableOrdersSummary([
      row({ seconds: 48, totalMinor: 1633 }),
      row({ seconds: 71, byName: 'Ana Costa', totalMinor: 4028 }),
      row({ seconds: 20, totalMinor: 100 }),
      row({ status: 'rejected', byName: 'Ana Costa', seconds: 700, rejectReason: 'Sold out' }),
      row({ status: 'expired', byName: null, seconds: null }),
      row({ status: 'pending', byName: null, seconds: null }),
    ]);
    expect(s).toEqual({
      requests: 6,
      accepted: 3,
      rejected: 1,
      expired: 1,
      waiting: 1,
      acceptedMinor: 5761,
      averageAcceptSeconds: 46,
      byWaiter: [
        { name: 'Marco Rossi', accepted: 2, rejected: 0, averageAcceptSeconds: 34 },
        { name: 'Ana Costa', accepted: 1, rejected: 1, averageAcceptSeconds: 71 },
      ],
    });
    expect(tableOrdersSummary([]).averageAcceptSeconds).toBeNull();
  });

  it('exports every request, and who answered with a line for the ones nobody did', () => {
    const rows = [
      row({ orderNumber: 10482 }),
      row({ status: 'rejected', rejectReason: '=Sold out', seconds: 70 }),
      row({ status: 'expired', byName: null, seconds: null }),
    ];
    const csv = csvRows(
      tableOrdersTables({
        businessId: 'x',
        locations: [],
        from: '2026-12-28',
        to: '2026-12-28',
        ...tableOrdersSummary(rows),
        rows,
      }),
    );
    const start = (first: string) => csv.filter((r) => r[0] === first);
    expect(csv.filter((r) => r[1] === 'Camden High St').map((r) => r.slice(3))).toEqual([
      ['1 × Tiramisu', '9.80', 'Accepted', '', 'Marco Rossi', '58', '10482'],
      // Typed text that looks like a formula is never one in a spreadsheet.
      ['1 × Tiramisu', '9.80', 'Rejected', "'=Sold out", 'Marco Rossi', '70', ''],
      ['1 × Tiramisu', '9.80', 'No answer', '', '', '', ''],
    ]);
    expect(start('Nobody')).toEqual([['Nobody', '', '', '1', '']]);
    expect(start('All')).toEqual([['All', '1', '1', '1', '58']]);
    expect(start('Accepted, with tax')).toEqual([['Accepted, with tax', '9.80']]);
  });

  it('writes the time to answer', () => {
    expect([answerTime(null), answerTime(58), answerTime(72)]).toEqual(['–', '58 s', '1 min 12 s']);
  });

  it('a table code is 128 bits', () => {
    expect(TABLE_CODE_PATTERN.test('Ab3_-xYz0123456789Ab3_')).toBe(true);
    expect(TABLE_CODE_PATTERN.test('Ab3_-xYz0123456789Ab3')).toBe(false);
  });
});
