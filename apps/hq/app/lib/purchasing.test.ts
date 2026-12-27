import { describe, expect, it } from 'vitest';
import { rateText, readBillLine, readRate } from './purchasing';

const typed = {
  description: ' Gloves ',
  accountId: 'a',
  qty: '4',
  price: '$12.50',
  discount: '10%',
  rate: '8.875',
  tax: null,
};
const total = (change: object) => {
  const r = readBillLine({ ...typed, ...change });
  return r.problem ?? r.worked.totalMinor;
};

describe('a bill line as it is typed', () => {
  it('reads percents to four decimals', () => {
    expect(['8.875', '10%', '', '100', '0.0001'].map(readRate)).toEqual([
      88_750, 100_000, 0, 1_000_000, 1,
    ]);
    expect(['101', '-1', 'x', '1.23456', '%5'].map(readRate)).toEqual(Array(5).fill(null));
    expect(rateText(88_750)).toBe('8.875');
  });

  it('works a line out from what was typed', () => {
    expect(readBillLine(typed)).toMatchObject({
      problem: null,
      line: { description: 'Gloves', qtyMilli: 4_000, unitPriceMinor: 1_250, taxMinor: null },
      worked: { discountMinor: 500, taxMinor: 399, totalMinor: 4_899 },
    });
    expect(total({ discount: '5.00' })).toBe(4_899);
    expect(total({ discount: '' })).toBe(5_444);
    expect(total({ tax: '4.01' })).toBe(4_901);
    expect(total({ rate: '' })).toBe(4_500);
  });

  it('says what is wrong with it', () => {
    expect(total({ qty: '0' })).toMatch(/quantity/);
    expect(total({ price: '' })).toMatch(/unit price/);
    expect(total({ discount: 'half' })).toMatch(/10% or 5.00/);
    expect(total({ discount: '60.00' })).toMatch(/more than the line/);
    expect(total({ rate: 'x' })).toMatch(/tax %/);
    expect(total({ tax: '' })).toMatch(/tax/);
    expect(total({ tax: '4.05' })).toMatch(/5 cents/);
  });
});
