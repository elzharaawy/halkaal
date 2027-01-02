import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { trialBalance } from './balances';
import { cashMovementEntry, cashOverShortEntry } from './cash';
import { LedgerError } from './errors';
import { post } from './post';
import type { Account } from './types';

const ORG = '01900000-0000-7000-8000-000000000001';
const BIZ = '01900000-0000-7000-8000-000000000002';

const acc = (id: string, code: string, type: Account['type']): Account => ({
  id,
  businessId: BIZ,
  code,
  name: code,
  type,
  currency: 'USD',
  isActive: true,
});
const chart = [
  acc('cash', '1000', 'asset'),
  acc('transit', '1020', 'asset'),
  acc('overshort', '6100', 'expense'),
  acc('paidouts', '6200', 'expense'),
];
const base = {
  orgId: ORG,
  businessId: BIZ,
  entryDate: '2026-12-19',
  currency: 'USD' as const,
  cashAccountId: 'cash',
};
const move = (kind: 'in' | 'out', amountMinor: number) =>
  cashMovementEntry({
    ...base,
    movementId: 'move-1',
    kind,
    amountMinor,
    reason: 'Change from the safe',
    cashInAccountId: 'transit',
    paidOutAccountId: 'paidouts',
  });
const close = (differenceMinor: number) =>
  cashOverShortEntry({
    ...base,
    shiftId: 'shift-1',
    drawerName: 'Drawer 1',
    differenceMinor,
    overShortAccountId: 'overshort',
  });
const balanceOf = (
  lines: readonly { accountId: string; debitMinor: number; creditMinor: number }[],
  id: string,
) => lines.filter((l) => l.accountId === id).reduce((s, l) => s + l.debitMinor - l.creditMinor, 0);

describe('cashMovementEntry()', () => {
  it('posts cash in: debit cash on hand, credit cash in transit', () => {
    const entry = post(move('in', 5000), chart);
    expect(balanceOf(entry.lines, 'cash')).toBe(5000);
    expect(balanceOf(entry.lines, 'transit')).toBe(-5000);
    expect(entry).toMatchObject({ sourceType: 'cash_movement', sourceId: 'move-1' });
    expect(entry.description).toBe('Cash in: Change from the safe');
  });

  it('posts a paid out: debit paid outs, credit cash on hand', () => {
    const entry = post(move('out', 1250), chart);
    expect(balanceOf(entry.lines, 'paidouts')).toBe(1250);
    expect(balanceOf(entry.lines, 'cash')).toBe(-1250);
    expect(entry.description).toMatch(/^Paid out/);
  });

  it('refuses zero, negative and fractional amounts', () => {
    for (const bad of [0, -1, 1.5]) expect(() => move('in', bad)).toThrow(LedgerError);
  });
});

describe('cashOverShortEntry()', () => {
  it('posts nothing when the drawer balances', () => {
    expect(close(0)).toBeNull();
  });

  it('posts an over as more cash on hand against cash over/short', () => {
    const entry = post(close(300)!, chart);
    expect(balanceOf(entry.lines, 'cash')).toBe(300);
    expect(balanceOf(entry.lines, 'overshort')).toBe(-300);
    expect(entry).toMatchObject({ sourceType: 'shift_close', sourceId: 'shift-1' });
    expect(entry.description).toBe('Drawer 1 over at close');
  });

  it('posts a short as an expense against cash on hand', () => {
    const entry = post(close(-725)!, chart);
    expect(balanceOf(entry.lines, 'overshort')).toBe(725);
    expect(balanceOf(entry.lines, 'cash')).toBe(-725);
    expect(entry.description).toBe('Drawer 1 short at close');
  });

  it('moves cash on hand by exactly the movements and the difference (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom('in' as const, 'out' as const),
            amount: fc.integer({ min: 1, max: 1e7 }),
          }),
          { maxLength: 10 },
        ),
        fc.integer({ min: -1e6, max: 1e6 }),
        (moves, diff) => {
          const entries = moves.map((m) => post(move(m.kind, m.amount), chart));
          const over = close(diff);
          if (over) entries.push(post(over, chart));
          const tb = trialBalance(entries, chart);
          expect(tb.totalDebitMinor).toBe(tb.totalCreditMinor);
          const cash = entries.flatMap((e) => e.lines).filter((l) => l.accountId === 'cash');
          const net = cash.reduce((s, l) => s + l.debitMinor - l.creditMinor, 0);
          const expected =
            moves.reduce((s, m) => s + (m.kind === 'in' ? m.amount : -m.amount), 0) + diff;
          expect(net).toBe(expected);
        },
      ),
    );
  });
});
