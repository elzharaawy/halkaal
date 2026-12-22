import type { OnlineOrder } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { arrivals, timeLeft, toCollect, waiting } from './online-feed';

let n = 0;
function order(over: Partial<OnlineOrder> = {}): OnlineOrder {
  n += 1;
  return {
    id: `019b2a00-0000-7000-8000-${String(n).padStart(12, '0')}`,
    status: 'pending',
    orderId: null,
    number: null,
    paid: false,
    guestName: 'Lucia',
    guestPhone: '+12125550100',
    note: null,
    pickupAt: '2026-12-23T18:45:00.000Z',
    expiresAt: '2026-12-23T18:10:00.000Z',
    createdAt: '2026-12-23T18:00:00.000Z',
    decidedAt: null,
    decidedByName: null,
    rejectReason: null,
    closedAt: null,
    closedByName: null,
    closedApprovedByName: null,
    closedReason: null,
    lines: [],
    subtotalMinor: 1000,
    taxMinor: 89,
    totalMinor: 1089,
    ...over,
  };
}

describe('online order feed', () => {
  it('chimes once per new waiting order, oldest first', () => {
    const a = order({ createdAt: '2026-12-23T18:01:00.000Z' });
    const b = order({ createdAt: '2026-12-23T18:00:00.000Z' });
    const decided = order({ status: 'rejected' });
    expect(arrivals(new Set(), [a, b, decided]).map((o) => o.id)).toEqual([b.id, a.id]);
    expect(arrivals(new Set([a.id, b.id]), [a, b])).toEqual([]);
  });

  it('lists waiting orders by expiry and accepted unpaid ones by pickup', () => {
    const late = order({ expiresAt: '2026-12-23T18:20:00.000Z' });
    const soon = order({ expiresAt: '2026-12-23T18:05:00.000Z' });
    expect(waiting([late, soon]).map((o) => o.id)).toEqual([soon.id, late.id]);
    const paid = order({ status: 'accepted', paid: true });
    const second = order({ status: 'accepted', pickupAt: '2026-12-23T19:00:00.000Z' });
    const first = order({ status: 'accepted', pickupAt: '2026-12-23T18:30:00.000Z' });
    expect(toCollect([paid, second, first]).map((o) => o.id)).toEqual([first.id, second.id]);
  });

  it('counts down the time left to accept', () => {
    const now = Date.parse('2026-12-23T18:05:55.000Z');
    expect(timeLeft('2026-12-23T18:10:00.000Z', now)).toBe('4:05');
    expect(timeLeft('2026-12-23T18:00:00.000Z', now)).toBe('0:00');
  });
});
