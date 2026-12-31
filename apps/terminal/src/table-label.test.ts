import type { FloorTable } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { tableLabel, textFor } from './table-label';

const now = Date.parse('2026-03-01T12:30:00Z');
const table = (order: object | null) => ({ name: '7', seats: 2, order }) as unknown as FloorTable;
const order = {
  id: 'o',
  orderNumber: 12,
  covers: 2,
  totalMinor: 5009,
  openedAt: '2026-03-01T12:00:00Z',
  allSent: true,
  billRequestedAt: null,
};

describe('what a table on the floor says', () => {
  it('a busy one has its bill, guests and minutes', () => {
    expect(tableLabel(table(order), now)).toBe(
      'Table 7, open order 12, $50.09, 2 guests, 30 minutes',
    );
    expect(
      tableLabel(
        table({ ...order, orderNumber: 0, covers: 1, billRequestedAt: order.openedAt }),
        now,
      ),
    ).toBe('Table 7, open order not numbered yet, $50.09, 1 guest, 30 minutes, bill requested');
  });

  it('one with ready food, or a question of the kitchen, says so', () => {
    const marked = (mark: object) =>
      tableLabel(table(order), now, { ready: 0, asks: 0, wait: 'fresh', ...mark });
    expect(marked({ ready: 2 })).toMatch(/, 30 minutes, 2 ready to serve$/);
    expect(marked({ ready: 1, asks: 1 })).toMatch(
      /, 1 ready to serve, the kitchen has a question$/,
    );
  });

  it('a free one stays as it was', () => {
    expect(tableLabel(table(null), now)).toBe('Table 7, free');
  });
});

describe('textFor', () => {
  it('takes a smaller size only when the words do not fit the table', () => {
    expect(textFor('$307.03', 76)).toBe('text-body-lg');
    expect(textFor('$2,047.94', 76)).toBe('text-body');
    expect(textFor('$12,047.94', 76)).toBe('text-body-sm'); // never smaller than that
    expect(textFor('$2,047.94', 180)).toBe('text-body-lg');
    expect(textFor('Terrace 12', 60)).toBe('text-body-sm');
  });
});
