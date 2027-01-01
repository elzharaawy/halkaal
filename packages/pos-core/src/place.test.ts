import { formatMinor, type PlaceOrder, type PosMenu } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PosError } from './errors';
import { priceLine } from './lines';
import { buildOrder } from './orders';
import {
  checkPlacedTotal,
  menuChanges,
  placedLines,
  samePlacement,
  type WantedLine,
} from './place';

const uuid = (n: number) => `019b2a00-0000-7000-8000-${String(n).padStart(12, '0')}`;
const LARGE = uuid(21);
const item = (
  n: number,
  priceMinor: number,
  groups: PosMenu['categories'][0]['items'][0]['modifierGroups'] = [],
) => ({
  id: uuid(100 + n),
  name: `Item ${n}`,
  description: null,
  priceMinor,
  taxCategoryId: uuid(9),
  stationId: n % 2 ? uuid(50) : null,
  modifierGroups: groups,
});
const size = (delta: number, name = 'Large') => [
  {
    id: uuid(20),
    name: 'Size',
    minSelect: 0,
    maxSelect: 1,
    options: [{ id: LARGE, name, priceDeltaMinor: delta }],
  },
];
const menuWith = (items: ReturnType<typeof item>[], ratePpm = 88_750): PosMenu => ({
  locationId: uuid(1),
  businessId: uuid(2),
  currency: 'USD',
  courseNames: [],
  taxCategories: [{ id: uuid(9), name: 'Sales tax', ratePpm }],
  stations: [],
  categories: [{ id: uuid(3), name: 'Mains', items }],
});
const want = (n: number, unitPriceMinor: number, over: Partial<WantedLine> = {}): WantedLine => ({
  id: uuid(500 + n),
  menuItemId: uuid(100 + n),
  quantity: 1,
  modifierOptionIds: [],
  seat: null,
  course: 1,
  note: null,
  unitPriceMinor,
  ...over,
});
const problem = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PosError) return { code: e.code, message: e.message, details: e.details };
    throw e;
  }
  return null;
};
const AT = '2027-01-01T12:00:00.000Z';
/** The order as the server keeps it: everything sent the moment it was opened. */
const orderOf = (lines: ReturnType<typeof placedLines>, over: object = {}) =>
  buildOrder({
    order: {
      id: uuid(700),
      locationId: uuid(1),
      orderNumber: 7,
      tradingDay: '2027-01-01',
      type: 'takeaway',
      status: 'open',
      tableId: null,
      covers: 1,
      note: null,
      version: 1,
      currency: 'USD',
      openedAt: AT,
      openedByName: 'Marco Rossi',
      closedAt: null,
      ...over,
    },
    lines: lines.map((l) => ({ ...l, status: 'sent' as const, sentAt: AT })),
    payments: [],
  });

describe('an order placed in one go', () => {
  const menu = menuWith([item(0, 1_400), item(1, 1_600, size(250))]);

  it('is priced by the menu, options included', () => {
    const lines = placedLines(menu, [
      want(0, 1_400, { quantity: 2, course: 2, seat: 3, note: 'Nut allergy' }),
      want(1, 1_850, { modifierOptionIds: [LARGE] }),
    ]);
    expect(lines).toMatchObject([
      {
        id: uuid(500),
        name: 'Item 0',
        quantity: 2,
        unitPriceMinor: 1_400,
        course: 2,
        seat: 3,
        note: 'Nut allergy',
        status: 'pending',
        stationId: null,
      },
      { id: uuid(501), unitPriceMinor: 1_850, stationId: uuid(50), modifiers: [{ name: 'Large' }] },
    ]);
  });

  it('names everything that changed since the waiter chose it, and places nothing', () => {
    const now = menuWith([item(1, 1_700, size(250)), item(2, 500, size(0))]);
    const lines = [
      want(0, 1_400),
      want(1, 1_850, { modifierOptionIds: [LARGE] }),
      want(2, 500, { modifierOptionIds: [uuid(77)] }),
    ];
    expect(problem(() => placedLines(now, lines, { nameOf: () => 'Lasagne' }))).toEqual({
      code: 'MENU_CHANGED',
      message:
        'Sold out: Lasagne. Other options now: Item 2. New price: Item 1 $19.50 (was $18.50).',
      details: {
        changes: [
          { lineId: uuid(500), kind: 'sold_out', name: 'Lasagne', unitPriceMinor: null },
          { lineId: uuid(501), kind: 'price', name: 'Item 1', unitPriceMinor: 1_950 },
          { lineId: uuid(502), kind: 'options', name: 'Item 2', unitPriceMinor: null },
        ],
      },
    });
    expect(menuChanges(menu, [want(0, 1_400)])).toEqual([]);
  });

  it('taken offline: a new price counts, but what is sold out is still refused', () => {
    const now = menuWith([item(0, 1_500)]);
    expect(placedLines(now, [want(0, 1_400)], { samePrices: false })[0]?.unitPriceMinor).toBe(
      1_500,
    );
    expect(problem(() => placedLines(now, [want(1, 1)], { samePrices: false }))?.code).toBe(
      'MENU_CHANGED',
    );
  });

  it('is never empty', () => {
    expect(problem(() => placedLines(menu, []))?.code).toBe('EMPTY_ORDER');
  });

  it('a total that is not the one on the tablet is for the waiter to see first', () => {
    const order = orderOf(placedLines(menuWith([item(0, 1_400)], 90_000), [want(0, 1_400)]));
    expect(() => checkPlacedTotal(order, order.totalMinor)).not.toThrow();
    expect(problem(() => checkPlacedTotal(order, 1_524))).toMatchObject({
      code: 'MENU_CHANGED',
      message: `The total is ${formatMinor(1_526)} now, not $15.24. Check the order and place it again.`,
    });
  });

  const asked = (over: Partial<PlaceOrder> = {}): PlaceOrder => ({
    id: uuid(700),
    locationId: uuid(1),
    type: 'takeaway',
    tableId: null,
    covers: 1,
    customerId: null,
    lines: [
      { ...want(0, 1_400, { quantity: 2 }) },
      { ...want(1, 1_850, { modifierOptionIds: [LARGE] }) },
    ],
    discount: null,
    totalMinor: 0,
    ...over,
  });

  it('knows the same request when it comes again, whatever was done on the bill since', () => {
    const first = asked();
    const order = orderOf(placedLines(menu, first.lines));
    expect(samePlacement(order, first)).toBe(true);
    const more = { ...order.lines[0]!, id: uuid(999), sentAt: '2027-01-01T12:30:00.000Z' };
    expect(
      samePlacement({ ...order, version: 9, status: 'paid', lines: [...order.lines, more] }, first),
    ).toBe(true);
  });

  it('a draft changed after its answer was lost is not the order that is there', () => {
    const first = asked();
    const order = orderOf(placedLines(menu, first.lines));
    const [a, b] = first.lines as [PlaceOrder['lines'][0], PlaceOrder['lines'][0]];
    for (const other of [
      { lines: [a] },
      { lines: [{ ...a, quantity: 3 }, b] },
      { lines: [a, { ...b, modifierOptionIds: [] }] },
      { lines: [a, b, want(0, 1_400, { id: uuid(600) })] },
      { lines: [{ ...a, note: 'No salt' }, b] },
      { type: 'dine_in', tableId: uuid(30) },
      { covers: 2 },
      { customerId: uuid(40) },
      { discount: { discountId: uuid(60), kind: 'percent', value: 100_000 } },
      { locationId: uuid(5) },
    ] as Partial<PlaceOrder>[])
      expect(samePlacement(order, asked(other)), JSON.stringify(other)).toBe(false);
  });

  it('a delivery to another address is another order', () => {
    const delivery = { name: 'Lucia Rossi', phone: '212 555 0100', address: '5 Bank Street' };
    const first = asked({ type: 'delivery', delivery });
    const order = {
      ...orderOf(placedLines(menu, first.lines)),
      type: 'delivery' as const,
      delivery,
    };
    expect(samePlacement(order, first)).toBe(true);
    for (const change of [
      { name: 'Lucia' },
      { phone: '212 555 0101' },
      { address: '6 Bank Street' },
    ])
      expect(
        samePlacement(order, asked({ type: 'delivery', delivery: { ...delivery, ...change } })),
      ).toBe(false);
  });

  it('comes to the same cent on the tablet and on the server (property)', () => {
    const arb = fc.record({
      items: fc.array(
        fc.record({
          price: fc.nat(30_000),
          delta: fc.nat(900),
          large: fc.boolean(),
          quantity: fc.integer({ min: 1, max: 99 }),
        }),
        { minLength: 1, maxLength: 12 },
      ),
      ratePpm: fc.integer({ min: 0, max: 150_000 }),
    });
    fc.assert(
      fc.property(arb, ({ items, ratePpm }) => {
        const m = menuWith(
          items.map((i, n) => item(n, i.price, size(i.delta))),
          ratePpm,
        );
        const lines = items.map((i, n) => {
          const options = i.large ? [LARGE] : [];
          return want(n, priceLine(m.categories[0]!.items[n]!, options).unitPriceMinor, {
            quantity: i.quantity,
            modifierOptionIds: options,
          });
        });
        const draft = buildOrder({
          order: orderOf([]),
          lines: placedLines(m, lines),
          payments: [],
        });
        const placed = orderOf(placedLines(m, lines));
        expect(placed.totalMinor).toBe(draft.totalMinor);
        expect(placed.subtotalMinor + placed.taxMinor).toBe(placed.totalMinor);
      }),
    );
  });
});
