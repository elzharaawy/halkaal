import { newId, type GivenDiscount } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { fixtures } from './fixtures';
import {
  addLineLocal,
  cancelLocal,
  discountLocal,
  mergeLocalFloor,
  openLocal,
  removeLineLocal,
  sendLocal,
  TableTaken,
  undiscountLocal,
  updateLineLocal,
  updateOrderLocal,
} from './local-order';

const now = new Date('2026-03-01T12:00:00Z');

function open() {
  const f = fixtures();
  const order = openLocal({
    id: newId(),
    locationId: f.locationId,
    type: 'dine_in',
    tableId: f.tables.one,
    covers: 2,
    menu: f.menu,
    floor: f.floor,
    known: [],
    staffName: 'Marco Rossi',
    now,
  });
  return { f, order };
}

describe('a drawer from an earlier trading day, without the Relay', () => {
  it('stops no new order: nobody can close it until the Relay is back', () => {
    const f = fixtures();
    // The Relay's last word: today's drawer, whose day ends at noon.
    const drawer = { day: '2026-02-28', until: now.toISOString(), old: false };
    const at = (ms: number, floor = { ...f.floor, drawer }) =>
      openLocal({
        id: newId(),
        locationId: f.locationId,
        type: 'takeaway',
        covers: 1,
        menu: f.menu,
        floor,
        known: [],
        staffName: 'Marco Rossi',
        now: new Date(now.getTime() + ms),
      });
    const before = at(-1);
    expect(before.status).toBe('open');
    // The day ended while the tablet was cut off, or the Relay had said so before it went.
    expect(at(0).status).toBe('open');
    expect(at(60_000, { ...f.floor, drawer: { ...drawer, old: true } }).status).toBe('open');
    // Nothing is open, or an older Relay says nothing about it: orders as before.
    expect(at(0, { ...f.floor, drawer: null as never }).status).toBe('open');
    expect(at(0, f.floor as never).status).toBe('open');
    // The bill from before is still changed.
    const more = addLineLocal(before, f.menu, {
      lineId: newId(),
      menuItemId: f.water.id,
      quantity: 1,
      modifierOptionIds: [],
      seat: null,
      course: 1,
    });
    expect(sendLocal(more, now).lines[0]!.status).toBe('sent');
  });
});

describe('whose bill it is, and discounts items brought along, without the Relay', () => {
  it('a bill opened here is its waiter’s, on the floor too', () => {
    const f = fixtures();
    const staffId = newId();
    const order = openLocal({
      id: newId(),
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.one,
      covers: 2,
      menu: f.menu,
      floor: f.floor,
      known: [],
      staffName: 'Marco Rossi',
      staffId,
      now,
    });
    expect(order).toMatchObject({ serverMembershipId: staffId, serverName: 'Marco Rossi' });
    const table = mergeLocalFloor(f.floor, [order]).tables.find((t) => t.id === f.tables.one);
    expect(table?.order).toMatchObject({ serverMembershipId: staffId, serverName: 'Marco Rossi' });
  });

  it('a new discount replaces what an item brought from another bill, and taking it off takes that too', () => {
    const { f, order } = open();
    const added = addLineLocal(order, f.menu, {
      lineId: newId(),
      menuItemId: f.water.id,
      quantity: 2,
      modifierOptionIds: [],
      seat: null,
      course: 1,
    });
    const sent = sendLocal(added, now);
    const given: GivenDiscount = {
      id: newId(),
      discountId: null,
      name: 'Regulars',
      kind: 'percent',
      value: 100_000,
      includesAlcohol: true,
      reason: null,
      at: now.toISOString(),
      byName: 'Ana Costa',
      approvedByName: null,
      limit: null,
      afterBill: false,
    };
    const line = {
      ...sent.lines[0]!,
      carried: {
        apart: true,
        shares: [{ given, on: 'bill' as const, amountMinor: 60, quantity: 2 }],
      },
    };
    const brought = { ...sent, lines: [line] };
    const wanted = { lineId: null, discountId: null, kind: 'percent' as const, value: 500_000 };
    const by = { manager: true, reason: 'Friends', byName: 'Ana Costa', approvedByName: null, now };
    // $6.00 of water at half price, not half of what was left after the old 60 cents.
    expect(discountLocal(brought, f.menu, wanted, by)).toMatchObject({
      subtotalMinor: 300,
      discountMinor: 300,
    });
    expect(undiscountLocal(brought, null)).toMatchObject({ subtotalMinor: 600, discountMinor: 0 });
  });
});

describe('orders taken on the tablet without the Relay', () => {
  it('opens an order with no number yet, at the table', () => {
    const { order } = open();
    expect(order).toMatchObject({
      orderNumber: 0,
      status: 'open',
      tableName: '1',
      covers: 2,
      version: 1,
      totalMinor: 0,
      openedByName: 'Marco Rossi',
    });
  });

  it('opens a delivery without a table, and corrects where it goes on a delivery only', () => {
    const { f, order } = open();
    const to = { name: 'Lucia Rossi', phone: '212 555 0100', address: '5 Bank Street' };
    const made = (over: object) =>
      openLocal({
        id: newId(),
        locationId: f.locationId,
        type: 'delivery',
        covers: 1,
        delivery: to,
        menu: f.menu,
        floor: f.floor,
        known: [],
        staffName: 'Marco Rossi',
        now: new Date(),
        ...over,
      });
    const delivery = made({});
    expect(delivery).toMatchObject({ type: 'delivery', tableName: null, delivery: to });
    expect(() => made({ tableId: f.tables.two })).toThrow('Only a dine-in order has a table');
    const moved = { ...to, address: '7 Bank Street' };
    const now = new Date();
    expect(updateOrderLocal(delivery, { delivery: moved }, now).delivery).toEqual(moved);
    expect(() => updateOrderLocal(order, { delivery: moved }, now)).toThrow('Only a delivery');
    expect(mergeLocalFloor(f.floor, [delivery]).takeaways).toHaveLength(1);
  });

  it('refuses a table that is taken, here or on the Relay', () => {
    const { f, order } = open();
    const again = () =>
      openLocal({
        id: newId(),
        locationId: f.locationId,
        type: 'dine_in',
        tableId: f.tables.one,
        covers: 1,
        menu: f.menu,
        floor: f.floor,
        known: [order],
        staffName: 'Ana Costa',
        now,
      });
    expect(again).toThrow(TableTaken);
    expect(() => again()).toThrow('already has an open order');
  });

  it('prices lines from the saved menu with tax on top, and checks modifiers', () => {
    const { f, order } = open();
    const sizeGroup = f.pizza.modifierGroups[0]!;
    expect(() =>
      addLineLocal(order, f.menu, {
        lineId: newId(),
        menuItemId: f.pizza.id,
        quantity: 1,
        modifierOptionIds: [],
        seat: null,
        course: 1,
      }),
    ).toThrow(`Choose 1 for ${sizeGroup.name}`);
    const next = addLineLocal(order, f.menu, {
      lineId: newId(),
      menuItemId: f.pizza.id,
      quantity: 2,
      modifierOptionIds: [f.size.id],
      seat: 1,
      course: 2,
    });
    // (1000 + 200) x 2 = 2400, tax 10% = 240
    expect(next).toMatchObject({
      subtotalMinor: 2400,
      taxMinor: 240,
      totalMinor: 2640,
      version: 2,
    });
    expect(next.pendingCount).toBe(1);
  });

  it('keeps the line id it was given, so the Relay ends up with the same one', () => {
    const { f, order } = open();
    const lineId = newId();
    const next = addLineLocal(order, f.menu, {
      lineId,
      menuItemId: f.water.id,
      quantity: 1,
      modifierOptionIds: [],
      seat: null,
      course: 1,
    });
    expect(next.lines[0]?.id).toBe(lineId);
  });

  it('edits and removes new lines, sends them, and will not edit or remove a sent one', () => {
    const { f, order } = open();
    const lineId = newId();
    let o = addLineLocal(order, f.menu, {
      lineId,
      menuItemId: f.water.id,
      quantity: 1,
      modifierOptionIds: [],
      seat: null,
      course: 1,
    });
    o = updateLineLocal(o, lineId, { quantity: 3, note: 'no ice' });
    expect(o.lines[0]).toMatchObject({ quantity: 3, note: 'no ice', grossMinor: 990 });
    const sent = sendLocal(o, now);
    expect(sent.lines[0]).toMatchObject({ status: 'sent', sentAt: now.toISOString() });
    expect(sent.pendingCount).toBe(0);
    expect(() => updateLineLocal(sent, lineId, { quantity: 1 })).toThrow('already sent');
    expect(() => removeLineLocal(sent, lineId)).toThrow('needs the Relay');
    expect(() => sendLocal(sent, now)).toThrow('nothing new to send');
    expect(removeLineLocal(o, lineId).lines).toHaveLength(0);
  });

  it('cancels an order', () => {
    const { order } = open();
    expect(cancelLocal(order, now)).toMatchObject({ status: 'void', closedAt: now.toISOString() });
  });
});

describe('the floor with this tablet’s own orders on it', () => {
  it('seats the order at its table and lists takeaways, and drops one that was cancelled', () => {
    const { f, order } = open();
    const takeaway = openLocal({
      id: newId(),
      locationId: f.locationId,
      type: 'takeaway',
      covers: 1,
      menu: f.menu,
      floor: f.floor,
      known: [],
      staffName: 'Marco Rossi',
      now,
    });
    const asked = updateOrderLocal(order, { billRequested: true }, now);
    expect(asked.billRequestedAt).toBe(now.toISOString());
    expect(
      mergeLocalFloor(f.floor, [asked]).tables.find((t) => t.order)?.order?.billRequestedAt,
    ).toBe(now.toISOString());
    expect(updateOrderLocal(asked, { billRequested: false }, now).billRequestedAt).toBeNull();
    const merged = mergeLocalFloor(f.floor, [order, takeaway]);
    expect(merged.tables.find((t) => t.id === f.tables.one)?.order?.id).toBe(order.id);
    expect(merged.tables.find((t) => t.id === f.tables.two)?.order).toBeNull();
    expect(merged.takeaways.map((o) => o.id)).toEqual([takeaway.id]);
    const rooms = [{ area: 'Main', background: 'bar', description: '' }];
    expect(mergeLocalFloor({ ...f.floor, rooms }, [order]).rooms).toEqual(rooms);

    const gone = mergeLocalFloor(merged, [cancelLocal(order, now)]);
    expect(gone.tables.find((t) => t.id === f.tables.one)?.order).toBeNull();
  });

  it('keeps whose bill it is, and takes the name off again', () => {
    const { order } = open();
    const dana = { customerId: newId(), customerName: 'Dana Whitfield' };
    const named = updateOrderLocal(order, dana, now);
    expect(named).toMatchObject(dana);
    expect(updateOrderLocal(named, { covers: 3 }, now)).toMatchObject({ ...dana, covers: 3 });
    expect(updateOrderLocal(named, { customerId: null }, now)).toMatchObject({
      customerId: null,
      customerName: null,
    });
  });
});
