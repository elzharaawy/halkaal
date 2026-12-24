import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { journalLineTables, quickBooksFiles } from './accountant-export';
import type { ExportLine } from './month-end';
import { csvRows } from './report-table';

const line = (over: Partial<ExportLine>): ExportLine => ({
  ref: 'JE-000001',
  entryDate: '2026-11-30',
  lateOf: null,
  sourceType: 'order',
  description: 'Sale',
  locationName: 'Camden High St',
  code: '1010',
  accountName: 'Card clearing',
  memo: null,
  debitMinor: 0,
  creditMinor: 0,
  ...over,
});
const sale = (minor: number, over: Partial<ExportLine> = {}) => [
  line({ debitMinor: minor, ...over }),
  line({ code: '4000', accountName: 'Food sales', creditMinor: minor, ...over }),
];
const cents = (v: string | undefined) => Math.round(Number(v || 0) * 100);

describe('QuickBooks Online journals', () => {
  it('sums a day and location into one journal with US dates', () => {
    const [file, ...rest] = quickBooksFiles([
      ...sale(1_000),
      ...sale(500),
      ...sale(200, { locationName: null }),
      line({
        code: '2300',
        accountName: 'Accounts payable',
        debitMinor: 300,
        entryDate: '2026-11-29',
      }),
      line({ code: '1100', accountName: 'Bank', creditMinor: 300, entryDate: '2026-11-29' }),
    ]);
    expect(rest).toEqual([]);
    expect(file!.slice(1).map((r) => [r[0], r[1], r[3], r[4], r[5], r[7], r[8]])).toEqual([
      ['TB-20261129-1', '11/29/2026', 'Bank', '', '3.00', '', 'Camden High St'],
      [
        'TB-20261129-1',
        '11/29/2026',
        'Accounts payable',
        '3.00',
        '',
        'Tably suppliers',
        'Camden High St',
      ],
      ['TB-20261130-1', '11/30/2026', 'Card clearing', '2.00', '', '', ''],
      ['TB-20261130-1', '11/30/2026', 'Food sales', '', '2.00', '', ''],
      ['TB-20261130-2', '11/30/2026', 'Card clearing', '15.00', '', '', 'Camden High St'],
      ['TB-20261130-2', '11/30/2026', 'Food sales', '', '15.00', '', 'Camden High St'],
    ]);
  });

  it('leaves out a day that comes to nothing, and an empty month is only a header', () => {
    const undone = [
      ...sale(1_000),
      ...sale(1_000).map((l) => ({ ...l, debitMinor: l.creditMinor, creditMinor: l.debitMinor })),
    ];
    expect(quickBooksFiles(undone)).toHaveLength(1);
    expect(quickBooksFiles(undone)[0]).toHaveLength(1);
    expect(quickBooksFiles([])[0]).toHaveLength(1);
  });

  it('every journal balances, no file is too long, no journal is cut, and nothing is lost', () => {
    const entry = fc
      .record({
        day: fc.integer({ min: 1, max: 28 }),
        place: fc.constantFrom('A', 'B', null),
        debit: fc.constantFrom('1000', '1010', '1100', '6300'),
        credit: fc.constantFrom('4000', '2100', '2300', '1020'),
        minor: fc.integer({ min: 1, max: 1_000_000 }),
      })
      .map(({ day, place, debit, credit, minor }) => {
        const at = { entryDate: `2026-11-${String(day).padStart(2, '0')}`, locationName: place };
        return [
          line({ ...at, code: debit, accountName: debit, debitMinor: minor }),
          line({ ...at, code: credit, accountName: credit, creditMinor: minor }),
        ];
      });
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 60 }), (entries) => {
        const lines = entries.flat();
        const files = quickBooksFiles(lines, 'USD', 20);
        const seen = new Map<string, number>();
        const totals = new Map<string, number>();
        files.forEach((f, i) => {
          expect(f.length - 1).toBeLessThanOrEqual(20);
          for (const r of f.slice(1)) {
            expect(seen.get(r[0]!) ?? i).toBe(i);
            seen.set(r[0]!, i);
            const net = cents(r[4]) - cents(r[5]);
            totals.set(r[0]!, (totals.get(r[0]!) ?? 0) + net);
            totals.set(r[3]!.slice(0, 4), (totals.get(r[3]!.slice(0, 4)) ?? 0) + net);
          }
        });
        for (const no of seen.keys()) expect(totals.get(no)).toBe(0);
        for (const code of new Set(lines.map((l) => l.code)))
          expect(totals.get(code) ?? 0).toBe(
            lines
              .filter((l) => l.code === code)
              .reduce((s, l) => s + l.debitMinor - l.creditMinor, 0),
          );
      }),
    );
  });
});

it('the plain CSV has every line, with the day a late one belongs to', () => {
  const rows = csvRows(journalLineTables(sale(1_000, { lateOf: '2026-10-31' })));
  expect(rows[1]).toEqual([
    'JE-000001',
    '2026-11-30',
    '2026-10-31',
    'Sale',
    'Sale',
    'Camden High St',
    '1010',
    'Card clearing',
    '',
    '10.00',
    '',
  ]);
  expect(rows).toHaveLength(3);
});
