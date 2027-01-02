import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { accountBalance, trialBalance } from './balances';
import { LedgerError, type LedgerErrorCode } from './errors';
import { post, reverse } from './post';
import type { Account, JournalEntryDraft } from './types';

const ORG = '01900000-0000-7000-8000-000000000001';
const BIZ = '01900000-0000-7000-8000-000000000002';
const OTHER_BIZ = '01900000-0000-7000-8000-000000000003';

function account(
  id: string,
  code: string,
  type: Account['type'],
  extra: Partial<Account> = {},
): Account {
  return { id, businessId: BIZ, code, name: code, type, currency: 'USD', isActive: true, ...extra };
}

const cash = account('acc-cash', '1000', 'asset');
const card = account('acc-card', '1010', 'asset');
const taxPayable = account('acc-tax', '2100', 'liability');
const sales = account('acc-sales', '4000', 'revenue');
const closed = account('acc-closed', '1999', 'asset', { isActive: false });
const foreign = account('acc-foreign', '1000', 'asset', { businessId: OTHER_BIZ });
const chart = [cash, card, taxPayable, sales, closed, foreign];

/** A $12.00 food sale paid by card: $10.00 net + $2.00 tax. */
function saleDraft(overrides: Partial<JournalEntryDraft> = {}): JournalEntryDraft {
  return {
    orgId: ORG,
    businessId: BIZ,
    entryDate: '2026-12-18',
    description: 'Card sale',
    currency: 'USD',
    lines: [
      { accountId: card.id, debitMinor: 1200 },
      { accountId: sales.id, creditMinor: 1000 },
      { accountId: taxPayable.id, creditMinor: 200 },
    ],
    ...overrides,
  };
}

function expectLedgerError(fn: () => unknown, code: LedgerErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(LedgerError);
    expect((error as LedgerError).code).toBe(code);
    return;
  }
  throw new Error(`Expected LedgerError ${code}, but nothing was thrown`);
}

describe('post()', () => {
  it('posts a balanced entry', () => {
    const entry = post(saleDraft(), chart, { now: () => new Date('2026-12-18T12:00:00Z') });
    expect(entry.totalMinor).toBe(1200);
    expect(entry.lines).toHaveLength(3);
    expect(entry.lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(entry.postedAt).toBe('2026-12-18T12:00:00.000Z');
    const debits = entry.lines.reduce((s, l) => s + l.debitMinor, 0);
    const credits = entry.lines.reduce((s, l) => s + l.creditMinor, 0);
    expect(debits).toBe(credits);
  });

  it('returns an immutable entry', () => {
    const entry = post(saleDraft(), chart);
    expect(Object.isFrozen(entry)).toBe(true);
    expect(Object.isFrozen(entry.lines)).toBe(true);
    expect(Object.isFrozen(entry.lines[0])).toBe(true);
  });

  it('rejects an unbalanced entry', () => {
    expectLedgerError(
      () =>
        post(
          saleDraft({
            lines: [
              { accountId: card.id, debitMinor: 1200 },
              { accountId: sales.id, creditMinor: 1000 },
              { accountId: taxPayable.id, creditMinor: 199 },
            ],
          }),
          chart,
        ),
      'UNBALANCED',
    );
  });

  it('rejects entries with fewer than two lines', () => {
    expectLedgerError(
      () => post(saleDraft({ lines: [{ accountId: cash.id, debitMinor: 1 }] }), chart),
      'TOO_FEW_LINES',
    );
    expectLedgerError(() => post(saleDraft({ lines: [] }), chart), 'TOO_FEW_LINES');
  });

  it.each([
    ['a fraction of a penny', 10.5],
    ['a negative amount', -100],
    ['NaN', Number.NaN],
    ['an unsafe integer', Number.MAX_SAFE_INTEGER + 2],
  ])('rejects %s', (_label, amount) => {
    expectLedgerError(
      () =>
        post(
          saleDraft({
            lines: [
              { accountId: cash.id, debitMinor: amount },
              { accountId: sales.id, creditMinor: amount },
            ],
          }),
          chart,
        ),
      'INVALID_AMOUNT',
    );
  });

  it('rejects a line with both a debit and a credit', () => {
    expectLedgerError(
      () =>
        post(
          saleDraft({
            lines: [
              { accountId: cash.id, debitMinor: 100, creditMinor: 100 },
              { accountId: sales.id, creditMinor: 0, debitMinor: 0 },
            ],
          }),
          chart,
        ),
      'BOTH_SIDES',
    );
  });

  it('rejects a line with neither a debit nor a credit', () => {
    expectLedgerError(
      () =>
        post(
          saleDraft({ lines: [{ accountId: cash.id }, { accountId: sales.id, creditMinor: 1 }] }),
          chart,
        ),
      'NO_SIDE',
    );
  });

  it('rejects unknown, inactive and other-business accounts', () => {
    const lines = (accountId: string) => [
      { accountId, debitMinor: 100 },
      { accountId: sales.id, creditMinor: 100 },
    ];
    expectLedgerError(() => post(saleDraft({ lines: lines('missing') }), chart), 'UNKNOWN_ACCOUNT');
    expectLedgerError(
      () => post(saleDraft({ lines: lines(closed.id) }), chart),
      'INACTIVE_ACCOUNT',
    );
    expectLedgerError(
      () => post(saleDraft({ lines: lines(foreign.id) }), chart),
      'BUSINESS_MISMATCH',
    );
  });

  it('rejects accounts in another currency', () => {
    const eur = { ...cash, id: 'acc-eur', currency: 'EUR' } as unknown as Account;
    expectLedgerError(
      () =>
        post(
          saleDraft({
            lines: [
              { accountId: eur.id, debitMinor: 100 },
              { accountId: sales.id, creditMinor: 100 },
            ],
          }),
          [...chart, eur],
        ),
      'CURRENCY_MISMATCH',
    );
  });

  it('rejects invalid dates and empty descriptions', () => {
    expectLedgerError(() => post(saleDraft({ entryDate: '2026-02-30' }), chart), 'INVALID_DATE');
    expectLedgerError(() => post(saleDraft({ entryDate: '18/12/2026' }), chart), 'INVALID_DATE');
    expectLedgerError(() => post(saleDraft({ description: '   ' }), chart), 'MISSING_DESCRIPTION');
  });

  it('accepts the chart as a Map', () => {
    const map = new Map(chart.map((a) => [a.id, a]));
    expect(post(saleDraft(), map).totalMinor).toBe(1200);
  });
});

describe('reverse()', () => {
  it('produces an equal and opposite entry that nets every account to zero', () => {
    const original = post(saleDraft(), chart);
    const reversal = reverse(original, chart, '2026-12-19');
    expect(reversal.reversesEntryId).toBe(original.id);
    expect(reversal.totalMinor).toBe(original.totalMinor);
    for (const a of [card, sales, taxPayable]) {
      expect(accountBalance(a, [original, reversal])).toBe(0);
    }
  });
});

describe('trialBalance()', () => {
  it('reports normal-side balances', () => {
    const entries = [
      post(saleDraft(), chart),
      post(
        saleDraft({
          description: 'Cash sale',
          lines: [
            { accountId: cash.id, debitMinor: 600 },
            { accountId: sales.id, creditMinor: 500 },
            { accountId: taxPayable.id, creditMinor: 100 },
          ],
        }),
        chart,
      ),
    ];
    const tb = trialBalance(entries, chart);
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebitMinor).toBe(1800);
    const byCode = Object.fromEntries(tb.rows.map((r) => [r.code, r.balanceMinor]));
    expect(byCode).toEqual({ '1000': 600, '1010': 1200, '2100': 300, '4000': 1500 });
  });
});

describe('properties', () => {
  const activeAccounts = [cash, card, taxPayable, sales];
  const accountIdArb = fc.constantFrom(...activeAccounts.map((a) => a.id));
  const amountArb = fc.integer({ min: 1, max: 10_000_000 });

  /** Generate a random balanced entry: random debits, then credits that split the same total. */
  const balancedDraftArb = fc
    .record({
      debits: fc.array(fc.tuple(accountIdArb, amountArb), { minLength: 1, maxLength: 6 }),
      creditAccounts: fc.array(accountIdArb, { minLength: 1, maxLength: 6 }),
    })
    .map(({ debits, creditAccounts }) => {
      const total = debits.reduce((s, [, amt]) => s + amt, 0);
      const n = Math.min(creditAccounts.length, total);
      const base = Math.floor(total / n);
      const credits = creditAccounts.slice(0, n).map((accountId, i) => ({
        accountId,
        creditMinor: i === 0 ? base + (total - base * n) : base,
      }));
      return saleDraft({
        lines: [
          ...debits.map(([accountId, debitMinor]) => ({ accountId, debitMinor })),
          ...credits,
        ],
      });
    });

  it('every accepted entry balances', () => {
    fc.assert(
      fc.property(balancedDraftArb, (draft) => {
        const entry = post(draft, chart);
        const debits = entry.lines.reduce((s, l) => s + l.debitMinor, 0);
        const credits = entry.lines.reduce((s, l) => s + l.creditMinor, 0);
        expect(debits).toBe(credits);
        expect(entry.totalMinor).toBe(debits);
      }),
    );
  });

  it('any entry whose debits and credits differ is rejected', () => {
    fc.assert(
      fc.property(balancedDraftArb, fc.integer({ min: 1, max: 1000 }), (draft, skew) => {
        const [first, ...rest] = draft.lines;
        const skewed = { ...first!, debitMinor: first!.debitMinor! + skew };
        expectLedgerError(() => post({ ...draft, lines: [skewed, ...rest] }, chart), 'UNBALANCED');
      }),
    );
  });

  it('the trial balance of any set of posted entries nets to zero', () => {
    fc.assert(
      fc.property(fc.array(balancedDraftArb, { maxLength: 20 }), (drafts) => {
        const entries = drafts.map((d) => post(d, chart));
        const tb = trialBalance(entries, chart);
        expect(tb.balanced).toBe(true);
        expect(tb.totalDebitMinor - tb.totalCreditMinor).toBe(0);
      }),
    );
  });
});
