import { describe, expect, it } from 'vitest';
import { agreedBy, writeOffTables, writeOffTotals, type WriteOffRegister } from './write-offs';

const row = (amountMinor: number, more: object = {}): WriteOffRegister['rows'][number] => ({
  writeOffId: '019b2a00-0000-7000-8000-000000000001',
  undo: false,
  day: '2026-12-22',
  writtenOffOn: '2026-12-22',
  customerId: null,
  staff: false,
  customerName: 'Lena Ortiz',
  amountMinor,
  reason: 'Moved away',
  asked: { name: 'Ana', at: '2026-12-20T17:12:00Z' },
  agreed: { name: 'Alex', at: '2026-12-22T10:30:00Z', ownApproval: false },
  undone: null,
  entryId: '019b2a00-0000-7000-8000-000000000002',
  entryNo: 415,
  ...more,
});

describe('the write-off register', () => {
  it('adds up, and what was undone counts below zero', () => {
    expect(writeOffTotals([])).toEqual({ writtenOffMinor: 0, undoneMinor: 0, costMinor: 0 });
    expect(writeOffTotals([row(4_000), row(6_000), row(-6_000, { undo: true })])).toEqual({
      writtenOffMinor: 10_000,
      undoneMinor: -6_000,
      costMinor: 4_000,
    });
  });

  it('says who agreed, also when nobody else did', () => {
    expect(agreedBy(row(1))).toBe('Alex');
    expect(agreedBy(row(1, { agreed: null }))).toBe('No second person');
    expect(
      agreedBy(row(1, { agreed: { name: 'Alex', at: '2026-12-22T10:30:00Z', ownApproval: true } })),
    ).toBe('Own approval');
  });

  it('writes the same rows and total into a file', () => {
    const undone = { name: 'Alex', at: '2026-12-27T11:00:00Z', reason: 'She paid' };
    const rows = [row(-4_000, { undo: true, day: '2026-12-27', undone }), row(4_000, { undone })];
    const [list, waiting, closed, books] = writeOffTables({
      businessId: row(1).writeOffId,
      from: '2026-12-01',
      to: '2026-12-31',
      rows,
      totals: writeOffTotals(rows),
      waiting: [],
      closed: [],
      alone: false,
      account: null,
      owedOn: null,
      staffOwedOn: null,
      books: { registerMinor: 0, typedMinor: 1_500, balanceMinor: 1_500, matches: true },
      notInSync: [],
    });
    const text = JSON.stringify(list!.rows);
    expect(list!.rows).toHaveLength(3);
    for (const part of ['Undone (written off 2026-12-22)', 'Undone by Alex', 'She paid', 'Ana'])
      expect(text).toContain(part);
    expect(waiting!.rows).toEqual([]);
    expect(closed!.rows).toEqual([]);
    expect(books!.rows).toHaveLength(3);
  });
});
