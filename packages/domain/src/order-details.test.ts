import { describe, expect, it } from 'vitest';
import { orderStaff, orderTimeline, type OrderStory } from './order-details';

const at = (minute: number) => `2026-12-01T18:${String(minute).padStart(2, '0')}:00.000Z`;
const line = (id: string, status: 'pending' | 'sent', ticketId: string | null) => ({
  id,
  name: id,
  quantity: 2,
  modifiers: [],
  seat: null,
  course: 'Mains',
  station: null,
  note: null,
  status,
  unitPriceMinor: 100,
  netMinor: 200,
  refundedQuantity: 0,
  comps: [],
  discount: null,
  discountMinor: 0,
  void: null,
  ticketId,
  sentAt: null,
  voidedAt: null,
});
const open: OrderStory = {
  status: 'open',
  openedAt: at(0),
  openedByName: 'Marco',
  closedAt: null,
  lines: [line('Pizza', 'sent', 't1'), line('Beer', 'sent', 't2')],
  discount: null,
  tickets: [
    { id: 't1', station: 'Kitchen', sentAt: at(5), doneAt: at(17) },
    { id: 't2', station: 'Bar', sentAt: at(5), doneAt: null },
  ],
  money: null,
  online: null,
  refused: [],
};

describe('the timeline of a bill', () => {
  it('makes one event of a send to two stations, and ends an open bill with what it waits for', () => {
    expect(orderTimeline(open)).toEqual([
      { kind: 'opened', at: at(0), title: 'Order opened', detail: 'Marco' },
      {
        kind: 'sent',
        at: at(5),
        title: 'Sent to kitchen',
        detail: 'Kitchen: 2× Pizza · Bar: 2× Beer',
      },
      { kind: 'ready', at: at(17), title: 'Kitchen ready', detail: null },
      { kind: 'waiting', at: null, title: 'Awaiting payment', detail: null },
    ]);
    const more = { ...open, lines: [...open.lines, line('Cake', 'pending', null)] };
    expect(orderTimeline(more).at(-1)).toMatchObject({ title: 'Not sent yet' });
  });

  it('starts an online order with the guest, then who accepted it', () => {
    const online = {
      ...open,
      openedAt: at(3),
      online: { placedAt: at(1), acceptedAt: at(3), acceptedByName: 'Ana' },
    };
    expect(orderTimeline(online).slice(0, 2)).toMatchObject([
      { kind: 'online', title: 'Ordered online' },
      { kind: 'opened', title: 'Accepted', detail: 'Ana' },
    ]);
    expect(orderStaff(online)).toEqual([{ name: 'Marco', did: ['Accepted the order'] }]);
  });
});
