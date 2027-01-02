import { newId, type Floor, type Order, type PosMenu } from '@tably/domain';
import { UNLOCK_MINUTES } from '@tably/pos-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  freeTables,
  isMine,
  lockedBy,
  movable,
  moveCount,
  openBills,
  stuckBill,
  unlocks,
} from './bills';
import { fixtures } from './fixtures';
import { addLineLocal, openLocal } from './local-order';
import type { Staff } from './shell';

const marco = { membershipId: newId(), displayName: 'Marco Rossi', canChangeOthers: false };
const ana = { membershipId: newId(), displayName: 'Ana Costa', canChangeOthers: false };
const as = (p: typeof marco) => p as unknown as Staff;

function bill(patch: Partial<Order> = {}) {
  const f = fixtures();
  const empty = openLocal({
    id: newId(),
    locationId: f.locationId,
    type: 'dine_in',
    tableId: f.tables.one,
    covers: 2,
    menu: f.menu,
    floor: f.floor,
    known: [],
    staffName: ana.displayName,
    staffId: ana.membershipId,
    now: new Date('2026-03-01T12:00:00Z'),
  });
  const order = addLineLocal(empty, f.menu, {
    lineId: newId(),
    menuItemId: f.water.id,
    quantity: 3,
    modifierOptionIds: [],
    seat: null,
    course: 1,
  });
  return { f, order: { ...order, ...patch } };
}
const protectedMenu = { protectWaiterBills: true } as PosMenu;

describe('whose bill it is on the till', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    unlocks.clear();
    vi.useRealTimers();
  });

  it('locks another waiter’s bill only where the venue protects them', () => {
    const { order } = bill();
    const at = (menu: PosMenu, me: Staff, online = false) =>
      lockedBy(order, { menu, me, online, open: unlocks.get() });
    expect(at(protectedMenu, as(marco))).toBe('Ana Costa');
    expect(at({} as PosMenu, as(marco))).toBeNull();
    expect(at(protectedMenu, as(ana))).toBeNull();
    expect(at(protectedMenu, { ...as(marco), canChangeOthers: true })).toBeNull();
    expect(at(protectedMenu, as(marco), true)).toBeNull();
  });

  it('goes by who has the bill now, not by who opened it', () => {
    const { order } = bill({ serverMembershipId: marco.membershipId, serverName: 'Marco Rossi' });
    const at = (me: Staff) =>
      lockedBy(order, { menu: protectedMenu, me, online: false, open: unlocks.get() });
    expect(at(as(marco))).toBeNull();
    expect(at(as(ana))).toBe('Marco Rossi');
  });

  it('a PIN opens one bill for one person, for a while', () => {
    const { order } = bill();
    const at = (me: Staff) =>
      lockedBy(order, { menu: protectedMenu, me, online: false, open: unlocks.get() });
    const sam = { ...marco, membershipId: newId() };
    unlocks.add(marco.membershipId, order.id);
    expect(at(as(marco))).toBeNull();
    expect(at(as(sam))).toBe('Ana Costa');
    vi.advanceTimersByTime(UNLOCK_MINUTES * 60_000 + 1);
    expect(at(as(marco))).toBe('Ana Costa');
    unlocks.add(marco.membershipId, order.id);
    unlocks.remove(marco.membershipId, order.id);
    expect(at(as(marco))).toBe('Ana Costa');
  });

  it('“My tables” follows a handover, also for two people with one name', () => {
    const { order } = bill({ serverMembershipId: marco.membershipId, serverName: 'Marco Rossi' });
    expect(isMine(order, as(marco))).toBe(true);
    expect(isMine(order, as(ana))).toBe(false);
    expect(isMine(order, { ...as(marco), membershipId: newId() })).toBe(false);
    // An older Relay does not say whose it is.
    const old = { ...order, serverMembershipId: undefined, serverName: undefined };
    expect(isMine(old, as(ana))).toBe(true);
  });
});

describe('where a bill or its items can go', () => {
  it('offers free tables by area, and the other open bills', () => {
    const { f, order } = bill();
    const takeaway = { ...order, id: newId(), tableId: null, tableName: null, orderNumber: 9 };
    const floor: Floor = {
      tables: f.floor.tables.map((t) =>
        t.id === f.tables.one
          ? {
              ...t,
              order: {
                id: order.id,
                orderNumber: 4,
                covers: 2,
                totalMinor: 990,
                openedAt: order.openedAt,
                openedByName: 'Ana Costa',
                serverName: 'Marco Rossi',
                allSent: true,
              },
            }
          : t,
      ),
      takeaways: [takeaway],
    };
    expect(freeTables(floor)).toEqual([
      { area: 'Main', tables: [expect.objectContaining({ id: f.tables.two })] },
    ]);
    expect(openBills(floor, takeaway.id)).toEqual([
      {
        id: order.id,
        name: '1 · #4',
        label: 'Table 1, #4',
        atTable: true,
        covers: 2,
        waiter: 'Marco Rossi',
        totalMinor: 990,
      },
    ]);
    expect(openBills(floor, order.id).map((b) => b.name)).toEqual(['Takeaway #9']);
  });

  it('says why a bill keeps its items: paid in part, being split, online', () => {
    const { order } = bill();
    expect(stuckBill(order, false)).toBeNull();
    expect(stuckBill({ ...order, splitAt: order.openedAt }, false)).toMatch(/being split/);
    expect(stuckBill(order, true)).toMatch(/online order/);
    const paid = { ...order, payments: [{}] as Order['payments'] };
    expect(stuckBill(paid, false)).toMatch(/already has a payment/);
  });

  it('counts what was chosen, and does not move everything', () => {
    const { f, order } = bill();
    const line = order.lines[0]!;
    const more = addLineLocal(order, f.menu, {
      lineId: newId(),
      menuItemId: f.water.id,
      quantity: 1,
      modifierOptionIds: [],
      seat: null,
      course: 1,
    });
    const other = more.lines[1]!;
    const gone = { ...more, lines: [line, { ...other, status: 'void' as const }] };
    expect(movable(more).map((l) => l.id)).toEqual([line.id, other.id]);
    expect(movable(gone).map((l) => l.id)).toEqual([line.id]);
    expect(moveCount(more, { [line.id]: 2 })).toEqual({
      lines: [{ lineId: line.id, quantity: 2 }],
      items: 2,
      all: false,
    });
    expect(moveCount(more, { [line.id]: 0 })).toMatchObject({ lines: [], items: 0, all: false });
    expect(moveCount(more, { [line.id]: 3, [other.id]: 1 })).toMatchObject({ items: 4, all: true });
    expect(moveCount(gone, { [line.id]: 3 })).toMatchObject({ all: true });
  });
});
