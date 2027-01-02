import type { AccountType, CashFlowKind } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cashFlowSections,
  cashHeld,
  GUEST_LINES,
  STAFF_LINES,
  type CashAccount,
  type CashMovement,
} from './cash-flow';

const account = (
  code: string,
  type: AccountType,
  cashFlow: CashFlowKind | null = null,
): CashAccount => ({ id: `id-${code}`, code, name: `Account ${code}`, type, cashFlow });

const CHART = [
  account('1000', 'asset'),
  account('1010', 'asset'),
  account('1020', 'asset'),
  account('1050', 'asset'),
  account('1060', 'asset'),
  account('1100', 'asset'),
  account('1110', 'asset', 'cash'),
  account('1500', 'asset', 'investing'),
  account('2100', 'liability'),
  account('2300', 'liability'),
  account('2500', 'liability', 'financing'),
  account('3000', 'equity'),
  account('4000', 'revenue'),
  account('6400', 'expense'),
];
const CASH = ['1000', '1010', '1020', '1100', '1110'].map((c) => `id-${c}`);

interface Entry {
  day: number;
  sale: boolean;
  venue: string | null;
  lines: { accountId: string; netMinor: number }[];
}
const net = (e: Entry, ids: readonly string[]) =>
  e.lines.reduce((n, l) => (ids.includes(l.accountId) ? n + l.netMinor : n), 0);
const touches = (e: Entry, ids: readonly string[]) =>
  e.lines.some((l) => ids.includes(l.accountId));
/** The other lines of the entries that touch cash, as the API reads them from the journal. */
const others = (entries: Entry[], ids: readonly string[]): CashMovement[] =>
  entries
    .filter((e) => touches(e, ids))
    .flatMap((e) =>
      e.lines
        .filter((l) => !ids.includes(l.accountId))
        .map((l) => ({ accountId: l.accountId, bySale: e.sale, amountMinor: 0 - l.netMinor })),
    );
const balances = (entries: Entry[]) => {
  const out = new Map<string, number>();
  for (const l of entries.flatMap((e) => e.lines))
    out.set(l.accountId, (out.get(l.accountId) ?? 0) + l.netMinor);
  return out;
};
const cashAccounts = (ids: readonly string[]) => CHART.filter((a) => ids.includes(a.id));

/** Balanced: the last line takes what is left. */
const entry = fc
  .record({
    day: fc.integer({ min: 0, max: 30 }),
    sale: fc.boolean(),
    venue: fc.constantFrom('a', 'b', null),
    typed: fc.array(
      fc.record({
        accountId: fc.constantFrom(...CHART.map((a) => a.id)),
        netMinor: fc.integer({ min: -500_000, max: 500_000 }),
      }),
      { minLength: 1, maxLength: 5 },
    ),
    last: fc.constantFrom(...CHART.map((a) => a.id)),
  })
  .map(({ typed, last, ...e }): Entry => ({
    ...e,
    lines: [...typed, { accountId: last, netMinor: 0 - typed.reduce((n, l) => n + l.netMinor, 0) }],
  }));

describe('cash flow', () => {
  it('whatever was posted: opening cash and the lines add up to closing cash', () => {
    fc.assert(
      fc.property(
        fc.array(entry, { maxLength: 40 }),
        fc.integer({ min: 0, max: 15 }),
        fc.integer({ min: 0, max: 15 }),
        fc.subarray(CASH, { minLength: 1 }),
        (entries, from, length, ids) => {
          const to = from + length;
          const during = entries.filter((e) => e.day >= from && e.day <= to);
          const held = (all: Entry[]) => cashHeld(cashAccounts(ids), balances(all));
          const opening = held(entries.filter((e) => e.day < from));
          const closing = held(entries.filter((e) => e.day <= to));
          const change = (all: Entry[]) => {
            const sections = cashFlowSections(CHART, others(all, ids));
            for (const s of sections)
              expect(s.lines.reduce((n, l) => n + l.amountMinor, 0)).toBe(s.totalMinor);
            return sections.reduce((n, s) => n + s.totalMinor, 0);
          };
          expect(opening.totalMinor + change(during)).toBe(closing.totalMinor);
          const nets = during.map((e) => net(e, ids));
          const into = nets.filter((n) => n > 0).reduce((a, b) => a + b, 0);
          const out = nets.filter((n) => n < 0).reduce((a, b) => a - b, 0);
          expect(opening.totalMinor + into - out).toBe(closing.totalMinor);
          // The venues and the entries of no venue are the whole of it.
          const venues = ['a', 'b', null].map((v) => change(during.filter((e) => e.venue === v)));
          expect(venues.reduce((a, b) => a + b, 0)).toBe(change(during));
        },
      ),
    );
  });

  it('puts each account in its part, what guests and staff owe on two lines each, sales first', () => {
    const at = (code: string, amountMinor: number, bySale = false) => ({
      accountId: `id-${code}`,
      bySale,
      amountMinor,
    });
    const sections = cashFlowSections(CHART, [
      at('6400', -290),
      at('2300', -3_000),
      at('1050', -4_888, true),
      at('1050', 4_888),
      at('1060', -2_178, true),
      at('1060', 3_000),
      at('2100', 1_776, true),
      at('4000', 20_000, true),
      at('1500', -80_000),
      at('2500', 50_000),
      at('3000', 100_000),
    ]);
    expect(sections.map((s) => [s.key, s.totalMinor])).toEqual([
      ['operating', 19_308],
      ['investing', -80_000],
      ['financing', 150_000],
    ]);
    expect(sections[0]!.lines.map((l) => [l.label, l.amountMinor])).toEqual([
      ['4000 Account 4000', 20_000],
      ['2100 Account 2100', 1_776],
      [GUEST_LINES.charged, -4_888],
      [GUEST_LINES.paid, 4_888],
      [STAFF_LINES.charged, -2_178],
      [STAFF_LINES.paid, 3_000],
      ['2300 Account 2300', -3_000],
      ['6400 Account 6400', -290],
    ]);
  });

  it('shows card payments not yet paid out apart from cash and bank', () => {
    expect(
      cashHeld(
        cashAccounts(CASH),
        new Map([
          ['id-1000', 500],
          ['id-1010', 70],
          ['id-1100', -20],
        ]),
      ),
    ).toEqual({ cashMinor: 480, cardMinor: 70, totalMinor: 550 });
  });

  it('counts a cash account left out of the look as operating', () => {
    const [operating] = cashFlowSections(CHART, [
      { accountId: 'id-1010', bySale: false, amountMinor: 700 },
    ]);
    expect(operating).toMatchObject({ key: 'operating', totalMinor: 700 });
  });
});
