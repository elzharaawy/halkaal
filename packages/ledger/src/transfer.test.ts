import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canTransfer, transferLines } from './transfer';

const lines = (...args: Parameters<typeof transferLines>) =>
  transferLines(...args).map((l) => [l.accountId, l.debitMinor, l.creditMinor]);

describe('balance transfer', () => {
  it('moves two accounts to the bank', () => {
    expect(
      lines(
        'asset',
        [
          { accountId: 'savings', balanceMinor: 50_000, amountMinor: 50_000 },
          { accountId: 'petty', balanceMinor: 20_000, amountMinor: 20_000 },
        ],
        'bank',
      ),
    ).toEqual([
      ['savings', 0, 50_000],
      ['petty', 0, 20_000],
      ['bank', 70_000, 0],
    ]);
  });
  it('moves equity by debiting it, and an overdrawn account the other way round', () => {
    expect(
      lines('equity', [{ accountId: '3900', balanceMinor: 800, amountMinor: 800 }], '3000'),
    ).toEqual([
      ['3900', 800, 0],
      ['3000', 0, 800],
    ]);
    expect(
      lines('asset', [{ accountId: 'old', balanceMinor: -300, amountMinor: 100 }], 'bank'),
    ).toEqual([
      ['old', 100, 0],
      ['bank', 0, 100],
    ]);
  });
  it('refuses more than there is, nothing, and accounts that cancel out', () => {
    const one = (balanceMinor: number, amountMinor: number, accountId = 'a') => ({
      accountId,
      balanceMinor,
      amountMinor,
    });
    const code = (from: ReturnType<typeof one>[]) => {
      try {
        transferLines('asset', from, 'to');
      } catch (e) {
        return (e as { code: string }).code;
      }
      return null;
    };
    expect(code([one(100, 101)])).toBe('MORE_THAN_BALANCE');
    expect(code([one(-100, 101)])).toBe('MORE_THAN_BALANCE');
    expect(code([one(0, 1)])).toBe('NOTHING_TO_MOVE');
    expect(code([one(100, 100), one(-100, 100, 'b')])).toBe('NOTHING_TO_MOVE');
  });
  it('always balances, and brings every account closer to zero, never past it', () => {
    const part = fc
      .record({
        balanceMinor: fc.integer({ min: -1_000_000, max: 1_000_000 }).filter((n) => n !== 0),
        share: fc.double({ min: 0, max: 1, noNaN: true }),
      })
      .map(({ balanceMinor, share }) => ({
        balanceMinor,
        amountMinor: Math.max(1, Math.round(Math.abs(balanceMinor) * share)),
      }));
    fc.assert(
      fc.property(
        fc.constantFrom('asset' as const, 'liability' as const, 'equity' as const),
        fc.array(part, { minLength: 1, maxLength: 6 }),
        (type, parts) => {
          const from = parts.map((p, i) => ({ ...p, accountId: `a${i}` }));
          const signed = (p: (typeof from)[number]) => Math.sign(p.balanceMinor) * p.amountMinor;
          fc.pre(from.reduce((n, p) => n + signed(p), 0) !== 0);
          const out = transferLines(type, from, 'to');
          const net = (l: (typeof out)[number]) =>
            type === 'asset' ? l.debitMinor - l.creditMinor : l.creditMinor - l.debitMinor;
          expect(out.reduce((n, l) => n + net(l), 0)).toBe(0);
          for (const [i, p] of from.entries()) {
            const after = p.balanceMinor + net(out[i]!);
            expect(Math.abs(after)).toBe(Math.abs(p.balanceMinor) - p.amountMinor);
          }
        },
      ),
    );
  });
  it('never touches an account that a record stands behind, or profit', () => {
    const a = (code: string, type: Parameters<typeof canTransfer>[0]['type'], isActive = true) =>
      canTransfer({ code, type, isActive });
    expect(
      canTransfer({ code: '1500', type: 'asset', isActive: true, purpose: 'asset_cost' }),
    ).toBe(false);
    for (const code of ['1000', '1010', '1020', '1050', '1060', '1200', '1210', '1220'])
      expect(a(code, 'asset'), code).toBe(false);
    for (const code of ['2100', '2200', '2300', '2410', '2420'])
      expect(a(code, 'liability'), code).toBe(false);
    expect(a('4000', 'revenue')).toBe(false);
    expect(a('6500', 'expense')).toBe(false);
    expect(a('1110', 'asset', false)).toBe(false);
    expect(a('1100', 'asset')).toBe(true);
    expect(a('3900', 'equity')).toBe(true);
  });
});
