import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => localStorage.setItem('tably.onRelay', '1'));

import type { PosMenu } from '@tably/domain';
import {
  addItem,
  deliveryOf,
  draftAgain,
  draftKey,
  drafts,
  editLine,
  emptyDraft,
  isEmpty,
  placementOf,
  previewOf,
  removeLine,
  setDetails,
  setType,
  type Draft,
} from './draft';
import { fixtures } from './fixtures';
import { localDb } from './local-db';
import type { PosItem } from './selection';

const one = { quantity: 1, seat: null, course: 1, note: null };
const about = { tableName: null, staffName: 'Marco Rossi' };

function start() {
  const f = fixtures();
  const [pizza, water] = f.menu.categories[0]!.items as [PosItem, PosItem];
  const key = draftKey(f.locationId, 'marco');
  return { f, pizza, water, key, draft: emptyDraft(key) };
}

describe('a new order before it is placed', () => {
  beforeEach(() => localDb.drafts.clear());

  it('counts the same thing up on one line, and keeps what differs apart', () => {
    const { f, pizza, water, draft } = start();
    let d = addItem(draft, f.menu, water, [], one);
    d = addItem(d, f.menu, water, [], { ...one, quantity: 2 });
    expect(d.lines).toMatchObject([{ name: 'Water', quantity: 3, unitPriceMinor: 300 }]);
    d = addItem(d, f.menu, water, [], { ...one, seat: 2 });
    d = addItem(d, f.menu, pizza, [f.size.id], one);
    expect(d.lines.map((l) => [l.name, l.quantity, l.seat, l.options])).toEqual([
      ['Water', 3, null, []],
      ['Water', 1, 2, []],
      ['Margherita', 1, null, ['Large']],
    ]);
    // Never more than one line may hold.
    d = addItem(d, f.menu, water, [], { ...one, quantity: 98 });
    expect(d.lines.map((l) => l.quantity)).toEqual([3, 1, 1, 98]);
  });

  it('is another command as soon as something on it changes, and stays the same order', () => {
    const { f, water, draft } = start();
    const d = addItem(draft, f.menu, water, [], one);
    const more = editLine(d, d.lines[0]!.id, { quantity: 2 });
    expect(new Set([draft.commandId, d.commandId, more.commandId]).size).toBe(3);
    expect(more.orderId).toBe(draft.orderId);
    expect(setType(more, 'dine_in')).toBe(more);
  });

  it('works out the totals like the server: tax per line, before and after a discount', () => {
    const { f, pizza, water, draft } = start();
    let d = addItem(draft, f.menu, pizza, [f.size.id], { ...one, quantity: 2 });
    d = addItem(d, f.menu, water, [], one);
    // 2 x 12.00 + 3.00 and 10% on each line.
    expect(previewOf(d, f.menu, about).order).toMatchObject({
      subtotalMinor: 2_700,
      taxMinor: 270,
      totalMinor: 2_970,
    });
    d = setDetails(d, {
      discount: { discountId: null, kind: 'percent', value: 100_000, reason: 'Guest complaint' },
    });
    const typed = previewOf(d, f.menu, about);
    expect(typed.order).toMatchObject({ subtotalMinor: 2_430, taxMinor: 243, totalMinor: 2_673 });
    // Typed by hand: always a manager's.
    expect(typed).toMatchObject({ needsApproval: true, discountProblem: null });
  });

  it('needs no manager within what staff may give, and says when a discount is gone', () => {
    const { f, water, draft } = start();
    const menu = {
      ...f.menu,
      discounts: {
        list: [
          { id: 'd1', name: 'Happy hour', kind: 'percent', value: 50_000, includesAlcohol: false },
        ],
        limit: { ppm: 100_000, maxMinor: 2_000 },
      },
    } as unknown as PosMenu;
    const d = setDetails(addItem(draft, menu, water, [], { ...one, quantity: 10 }), {
      discount: { discountId: 'd1', kind: 'percent', value: 50_000, reason: null },
    });
    expect(previewOf(d, menu, about)).toMatchObject({
      needsApproval: false,
      discountProblem: null,
      order: { totalMinor: 3_135 },
    });
    const gone = previewOf(d, f.menu, about);
    expect(gone.discountProblem).toBeTruthy();
    expect(gone.order.totalMinor).toBe(3_300);
  });

  it('keeps the price the waiter saw until they take the new one, and the price of something sold out', () => {
    const { f, pizza, water, draft } = start();
    const d = addItem(addItem(draft, f.menu, water, [], one), f.menu, pizza, [f.size.id], one);
    const dearer = structuredClone(f.menu);
    dearer.categories[0]!.items[1]!.priceMinor = 350;
    dearer.categories[0]!.items = dearer.categories[0]!.items.filter((i) => i.id !== pizza.id);
    const now = previewOf(d, dearer, about);
    expect(now.order.totalMinor).toBe(1_650);
    expect(now.changes).toEqual([
      { lineId: d.lines[0]!.id, kind: 'price', name: 'Water', unitPriceMinor: 350 },
      { lineId: d.lines[1]!.id, kind: 'sold_out', name: 'Margherita', unitPriceMinor: null },
    ]);
    const decided = removeLine(
      editLine(d, d.lines[0]!.id, { unitPriceMinor: 350 }),
      d.lines[1]!.id,
    );
    const after = previewOf(decided, dearer, about);
    expect(after.changes).toEqual([]);
    expect(after.order.totalMinor).toBe(385);
  });

  it('has a table and seats only while it is for a table', () => {
    const { f, water, draft } = start();
    const d = setDetails(addItem(draft, f.menu, water, [], { ...one, seat: 2 }), {
      tableId: f.tables.one,
      covers: 4,
    });
    expect(placementOf(d, f.locationId, 330)).toMatchObject({
      id: d.orderId,
      type: 'dine_in',
      tableId: f.tables.one,
      covers: 4,
      totalMinor: 330,
      lines: [{ quantity: 1, seat: 2, unitPriceMinor: 300 }],
    });
    expect(placementOf(setType(d, 'takeaway'), f.locationId, 330)).toMatchObject({
      type: 'takeaway',
      tableId: null,
      covers: 1,
      lines: [{ seat: null }],
    });
  });

  it('goes somewhere only while it is a delivery, and keeps what was typed through a wrong tap', () => {
    const { f, water, draft } = start();
    const to = { name: 'Lucia Rossi', phone: '212 555 0100', address: '5 Bank Street' };
    const table = setDetails(addItem(draft, f.menu, water, [], { ...one, seat: 2 }), {
      tableId: f.tables.one,
    });
    const d = setDetails(setType(table, 'delivery'), { delivery: to });
    expect(placementOf(d, f.locationId, 330)).toMatchObject({
      type: 'delivery',
      tableId: null,
      covers: 1,
      delivery: to,
      lines: [{ seat: null }],
    });
    const taken = previewOf(setType(d, 'takeaway'), f.menu, about).order;
    const brought = previewOf(d, f.menu, about).order;
    // The same prices and tax either way.
    expect(brought).toMatchObject({ type: 'delivery', delivery: to, totalMinor: taken.totalMinor });
    expect(taken.delivery).toBeNull();
    expect(placementOf(setType(d, 'takeaway'), f.locationId, 330).delivery).toBeNull();
    expect(deliveryOf(setType(setType(d, 'takeaway'), 'delivery'))).toEqual(to);
    // Nothing chosen yet, but somebody would miss the address.
    expect(isEmpty(setDetails(draft, { delivery: to }))).toBe(false);
  });

  it('stays on the tablet for the person who made it, for a day, and is shown to nobody else', async () => {
    const { f, water, draft, key } = start();
    const d = addItem(draft, f.menu, water, [], one);
    await drafts.save(d);
    expect(await drafts.load(key)).toEqual(d);
    expect(isEmpty(await drafts.load(draftKey(f.locationId, 'ana')))).toBe(true);
    expect(isEmpty(await drafts.load(draftKey('another-venue', 'marco')))).toBe(true);
    // Somebody else signs in two days later: what was left behind is gone.
    await drafts.load(draftKey(f.locationId, 'ana'), Date.now() + 48 * 3_600_000);
    expect(isEmpty(await drafts.load(key))).toBe(true);
  });

  it('comes back as a new order after the Relay refused it', () => {
    const { f, water, draft, key } = start();
    const d: Draft = setDetails(addItem(draft, f.menu, water, [], one), { tableId: f.tables.one });
    const again = draftAgain(key, d);
    expect(again.orderId).not.toBe(d.orderId);
    expect(again.lines[0]!.id).not.toBe(d.lines[0]!.id);
    expect(again).toMatchObject({ tableId: f.tables.one, lines: [{ name: 'Water', quantity: 1 }] });
  });
});
