import { describe, expect, it } from 'vitest';
import { readSent } from './sent';

const token = (c: string) => c.repeat(43);
const HOUR = 3_600_000;

describe('orders sent from this phone', () => {
  it('keeps the tokens of the last 12 hours, at most 20, and nothing that is not one', () => {
    const now = 100 * HOUR;
    const raw = JSON.stringify([
      { token: token('a'), at: now - HOUR },
      { token: token('b'), at: now - 13 * HOUR },
      { token: 'short', at: now },
      { at: now },
      null,
    ]);
    expect(readSent(raw, now)).toEqual([{ token: token('a'), at: now - HOUR }]);
    expect(
      readSent(JSON.stringify(Array(30).fill({ token: token('c'), at: now })), now),
    ).toHaveLength(20);
    for (const broken of [null, '', '{', '{"a":1}', '"x"'])
      expect(readSent(broken, now)).toEqual([]);
  });
});
