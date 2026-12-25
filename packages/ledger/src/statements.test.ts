import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  balanceSheet,
  fiscalYearStart,
  netProfit,
  pnlSectionOf,
  profitAndLoss,
  type AccountMovement,
  type StatementAccount,
} from './statements';

const BIZ = '01900000-0000-7000-8000-000000000002';
const acc = (
  id: string,
  code: string,
  type: StatementAccount['type'],
  reportGroup: string | null = null,
): StatementAccount => ({
  id,
  businessId: BIZ,
  code,
  name: `Account ${code}`,
  type,
  currency: 'USD',
  isActive: true,
  reportGroup,
});
const chart = [
  acc('cash', '1000', 'asset'),
  acc('bank', '1100', 'asset'),
  acc('stock', '1200', 'asset'),
  acc('tax', '2100', 'liability'),
  acc('ap', '2300', 'liability'),
  acc('owner', '3000', 'equity'),
  acc('food', '4000', 'revenue'),
  acc('drink', '4010', 'revenue'),
  acc('cogs', '5000', 'expense'),
  acc('rent', '6500', 'expense', 'Rent and rates'),
  acc('rates', '6510', 'expense', 'Rent and rates'),
  acc('wages', '7000', 'expense'),
  acc('interest', '8100', 'revenue'),
  acc('bankfees', '9100', 'expense'),
];
const ids = chart.map((a) => a.id);

interface Entry {
  day: string;
  lines: AccountMovement[];
}

const DAY0 = Date.UTC(2025, 0, 1);
const dayOf = (offset: number) => new Date(DAY0 + offset * 86_400_000).toISOString().slice(0, 10);
const before = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** A balanced entry: random debits on random accounts, one credit line for the total. */
const entryArb = fc
  .record({
    offset: fc.integer({ min: 0, max: 1_000 }),
    debits: fc.array(
      fc.record({ id: fc.constantFrom(...ids), amount: fc.integer({ min: 1, max: 5_000_000 }) }),
      { minLength: 1, maxLength: 4 },
    ),
    credit: fc.constantFrom(...ids),
  })
  .map(({ offset, debits, credit }): Entry => {
    const total = debits.reduce((s, d) => s + d.amount, 0);
    return {
      day: dayOf(offset),
      lines: [
        ...debits.map((d) => ({ accountId: d.id, debitMinor: d.amount, creditMinor: 0 })),
        { accountId: credit, debitMinor: 0, creditMinor: total },
      ],
    };
  });

const movements = (entries: Entry[], from: string | null, to: string) =>
  entries.filter((e) => (from === null || e.day >= from) && e.day <= to).flatMap((e) => e.lines);

const column = (entries: Entry[], asOf: string, startMonth: number) => ({
  closing: movements(entries, null, asOf),
  beforeYear: movements(entries, null, before(fiscalYearStart(asOf, startMonth))),
});

describe('profit and loss', () => {
  it('lays accounts out by code and groups report groups into one line', () => {
    expect(chart.map((a) => pnlSectionOf(a))).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      'revenue',
      'revenue',
      'cost_of_sales',
      'operating_expenses',
      'operating_expenses',
      'operating_expenses',
      'other',
      'other',
    ]);
    const pnl = profitAndLoss(chart, [
      [
        { accountId: 'food', debitMinor: 0, creditMinor: 100_000 },
        { accountId: 'cogs', debitMinor: 30_000, creditMinor: 0 },
        { accountId: 'rent', debitMinor: 20_000, creditMinor: 0 },
        { accountId: 'rates', debitMinor: 5_000, creditMinor: 0 },
        { accountId: 'bankfees', debitMinor: 1_000, creditMinor: 0 },
        { accountId: 'cash', debitMinor: 44_000, creditMinor: 0 },
      ],
    ]);
    const opex = pnl.sections.find((s) => s.key === 'operating_expenses')!;
    expect(opex.rows).toEqual([
      {
        key: 'group:Rent and rates',
        label: 'Rent and rates',
        code: '6500',
        accountIds: ['rent', 'rates'],
        amountsMinor: [-25_000],
      },
    ]);
    expect(pnl.revenueMinor).toEqual([100_000]);
    expect(pnl.grossProfitMinor).toEqual([70_000]);
    expect(pnl.operatingProfitMinor).toEqual([45_000]);
    expect(pnl.netProfitMinor).toEqual([44_000]);
  });
});

describe('fiscalYearStart', () => {
  it.each([
    ['2026-12-21', 1, '2026-01-01'],
    ['2026-03-31', 4, '2025-04-01'],
    ['2026-04-01', 4, '2026-04-01'],
    ['2026-12-31', 12, '2026-12-01'],
  ])('%s with year from month %i starts %s', (day, month, start) => {
    expect(fiscalYearStart(day, month)).toBe(start);
  });
});

describe('statement invariants on generated ledgers', () => {
  it('5: assets = liabilities + equity on every balance sheet', () => {
    fc.assert(
      fc.property(
        fc.array(entryArb, { maxLength: 40 }),
        fc.integer({ min: 0, max: 1_100 }),
        fc.integer({ min: 1, max: 12 }),
        (entries, at, startMonth) => {
          const bs = balanceSheet(chart, [column(entries, dayOf(at), startMonth)]);
          expect(bs.balanced).toEqual([true]);
          expect(bs.totalAssetsMinor[0]).toBe(bs.liabilitiesAndEquityMinor[0]);
        },
      ),
    );
  });

  it('4: P&L net profit = the change in retained earnings + current-year result', () => {
    fc.assert(
      fc.property(
        fc.array(entryArb, { maxLength: 40 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 1, max: 12 }),
        (entries, start, length, startMonth) => {
          const from = dayOf(start);
          const to = dayOf(start + length);
          const pnl = profitAndLoss(chart, [movements(entries, from, to)]);
          const bs = balanceSheet(chart, [
            column(entries, to, startMonth),
            column(entries, before(from), startMonth),
          ]);
          const equityFromResults = (i: number) =>
            bs.sections
              .find((s) => s.key === 'equity')!
              .rows.filter((r) => r.key.startsWith('computed:'))
              .reduce((s, r) => s + r.amountsMinor[i]!, 0);
          expect(pnl.netProfitMinor[0]).toBe(equityFromResults(0) - equityFromResults(1));
          expect(netProfit(chart, movements(entries, from, to))).toBe(pnl.netProfitMinor[0]);
        },
      ),
    );
  });
});
