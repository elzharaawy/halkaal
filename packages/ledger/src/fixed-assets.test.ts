import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { trialBalance } from './balances';
import {
  assetAddedEntry,
  assetDisposalEntry,
  depreciationEntry,
  lossesUndoneEntry,
} from './fixed-assets';
import { post, reversalOf } from './post';
import type { Account, JournalEntryDraft } from './types';

const base = {
  orgId: 'org',
  businessId: 'biz',
  locationId: 'loc',
  entryDate: '2026-12-03',
  currency: 'USD' as const,
};
const TYPES = { 1: 'asset', 3: 'equity', 6: 'expense' } as const;
const chart: Account[] = ['1100', '1500', '1590', '3900', '6520', '6700', '6710'].map((code) => ({
  id: code,
  businessId: 'biz',
  code,
  name: code,
  type: TYPES[code[0] as unknown as keyof typeof TYPES],
  currency: 'USD',
  isActive: true,
}));
const show = (d: JournalEntryDraft) =>
  d.lines.map((l) => [l.accountId, (l.debitMinor ?? 0) - (l.creditMinor ?? 0)]);
const balances = (...drafts: JournalEntryDraft[]) =>
  Object.fromEntries(
    trialBalance(
      drafts.map((d) => post(d, chart)),
      chart,
    ).rows.map((r) => [r.code, r.debitMinor - r.creditMinor]),
  );

const added = (more: object = {}) =>
  assetAddedEntry({
    ...base,
    assetId: 'a',
    name: 'Espresso machine',
    costMinor: 600_000,
    costAccountId: '1500',
    fromAccountId: '1100',
    ...more,
  });
const run = (amounts: number[]) =>
  depreciationEntry({
    ...base,
    runId: 'r',
    month: 'December 2026',
    amounts,
    expenseAccountId: '6700',
    lostAccountId: '1590',
  });
const gone = (more: object = {}) =>
  assetDisposalEntry({
    ...base,
    disposalId: 'd',
    kind: 'sold',
    name: 'Espresso machine',
    costMinor: 600_000,
    lostMinor: 27_498,
    paidMinor: 500_000,
    costAccountId: '1500',
    lostAccountId: '1590',
    bankAccountId: '1100',
    resultAccountId: '6710',
    ...more,
  });

describe('fixed assets in the books', () => {
  it('the plan’s espresso machine: bought, three months, sold', () => {
    expect(show(added())).toEqual([
      ['1500', 600_000],
      ['1100', -600_000],
    ]);
    expect(show(run([9_166])!)).toEqual([
      ['6700', 9_166],
      ['1590', -9_166],
    ]);
    expect(show(gone())).toEqual([
      ['1100', 500_000],
      ['1590', 27_498],
      ['6710', 72_502],
      ['1500', -600_000],
    ]);
    const all = balances(added(), run([9_166])!, run([9_166])!, run([9_166])!, gone());
    expect(all).toMatchObject({ '1100': -100_000, '6700': 27_498, '6710': 72_502 });
    expect([all['1500'] ?? 0, all['1590'] ?? 0]).toEqual([0, 0]);
  });

  it('owned before, moved from an expense, a gain, scrapped, and one entry for several assets', () => {
    expect(
      show(
        added({ fromAccountId: '3900', lostBefore: { accountId: '1590', amountMinor: 150_000 } }),
      ),
    ).toEqual([
      ['1500', 600_000],
      ['1590', -150_000],
      ['3900', -450_000],
    ]);
    // all of it lost: nothing is left to come from equity
    expect(
      show(
        added({ fromAccountId: '3900', lostBefore: { accountId: '1590', amountMinor: 600_000 } }),
      ),
    ).toHaveLength(2);
    expect(show(added({ fromAccountId: '6520' }))[1]).toEqual(['6520', -600_000]);
    expect(show(gone({ paidMinor: 600_000 }))).toContainEqual(['6710', -27_498]);
    expect(show(gone({ kind: 'scrapped', paidMinor: 0 }))).toEqual([
      ['1590', 27_498],
      ['6710', 572_502],
      ['1500', -600_000],
    ]);
    expect(show(gone({ kind: 'scrapped', paidMinor: 0, lostMinor: 600_000 }))).toHaveLength(2);
    expect(show(run([9_166, 0, 10_000])!)[0]).toEqual(['6700', 19_166]);
    expect(run([0, 0])).toBeNull();
  });

  it('refuses what cannot be', () => {
    expect(() => added({ costMinor: 0 })).toThrow(/whole cents/);
    expect(() => added({ costMinor: 1.5 })).toThrow(/whole cents/);
    expect(() => added({ lostBefore: { accountId: '1590', amountMinor: 600_001 } })).toThrow(
      /more than it cost/,
    );
    expect(() => run([-1])).toThrow(/whole cents/);
    expect(() => gone({ paidMinor: -1 })).toThrow(/whole cents/);
  });

  it('whatever happens to an asset, its end leaves nothing on 1500 and 1590, and undoing everything leaves nothing at all', () => {
    const money = fc.integer({ min: 1, max: 50_000_000 });
    fc.assert(
      fc.property(money, fc.array(money, { maxLength: 12 }), money, (left, months, paidMinor) => {
        const lostMinor = months.reduce((n, m) => n + m, 0);
        const costMinor = left + lostMinor;
        const bought = added({ costMinor });
        const runs = months.map((m) => run([m])!);
        const end = gone({ costMinor, lostMinor, paidMinor });
        const books = balances(bought, ...runs, end);
        expect([books['1500'] ?? 0, books['1590'] ?? 0]).toEqual([0, 0]);
        expect((books['6700'] ?? 0) + (books['6710'] ?? 0)).toBe(costMinor - paidMinor);
        const undo = (d: JournalEntryDraft) => reversalOf(post(d, chart), '2027-01-01');
        const none = balances(
          bought,
          ...runs,
          undo(bought),
          ...(lostMinor
            ? [
                lossesUndoneEntry({
                  ...base,
                  assetId: 'a',
                  name: 'x',
                  amountMinor: lostMinor,
                  expenseAccountId: '6700',
                  lostAccountId: '1590',
                }),
              ]
            : []),
        );
        expect(Object.values(none).every((n) => n === 0)).toBe(true);
      }),
    );
  });
});
