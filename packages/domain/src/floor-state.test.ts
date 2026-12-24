import { describe, expect, it } from 'vitest';
import { tableState } from './floor-state';

const now = Date.parse('2026-12-24T20:00:00Z');
const order = (minutes: number, over: object = {}) => ({
  openedAt: new Date(now - minutes * 60_000).toISOString(),
  allSent: true,
  totalMinor: 1000,
  ...over,
});

describe('tableState', () => {
  it('follows a table from free to paying', () => {
    expect(tableState(null, now)).toBe('available');
    expect(tableState(order(5, { allSent: false }), now)).toBe('seated');
    expect(tableState(order(5, { totalMinor: 0 }), now)).toBe('seated');
    expect(tableState(order(89), now)).toBe('ordered');
    expect(tableState(order(90), now)).toBe('long');
  });
  it('puts a requested bill first, however long the table has been open', () => {
    const billRequestedAt = new Date(now).toISOString();
    expect(tableState(order(20, { billRequestedAt }), now)).toBe('bill');
    expect(tableState(order(120, { billRequestedAt }), now)).toBe('bill');
    expect(tableState(order(120, { billRequestedAt: null }), now)).toBe('long');
  });
});
