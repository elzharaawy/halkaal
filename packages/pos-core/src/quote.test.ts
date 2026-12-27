import { computeTax, MAX_PICKUP_SLOTS, type PosMenu } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isOpenAt,
  pickupSlots,
  priceBasket,
  quoteOnlineOrder,
  zonedInstant,
  type PickupRules,
} from './quote';

const uuid = (n: number) => `019b2a00-0000-7000-8000-${String(n).padStart(12, '0')}`;
const TAX = uuid(900);

function menuOf(
  items: {
    price: number;
    ratePpm?: number;
    groups?: PosMenu['categories'][number]['items'][number]['modifierGroups'];
  }[],
): PosMenu {
  return {
    locationId: uuid(1),
    businessId: uuid(2),
    currency: 'USD',
    courseNames: [],
    taxCategories: [
      { id: TAX, name: 'Sales tax', ratePpm: 88_750 },
      ...items.map((it, i) => ({
        id: uuid(800 + i),
        name: `Rate ${i}`,
        ratePpm: it.ratePpm ?? 88_750,
      })),
    ],
    stations: [],
    categories: [
      {
        id: uuid(3),
        name: 'Mains',
        items: items.map((it, i) => ({
          id: uuid(100 + i),
          name: `Item ${i}`,
          description: null,
          priceMinor: it.price,
          taxCategoryId: uuid(800 + i),
          stationId: null,
          modifierGroups: it.groups ?? [],
        })),
      },
    ],
  };
}

const OPEN_ALL_WEEK = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday,
  opensMinute: 11 * 60 + 30,
  closesMinute: 22 * 60,
}));
const rules = (over: Partial<PickupRules> = {}): PickupRules => ({
  weekly: OPEN_ALL_WEEK,
  closedDays: [],
  timezone: 'America/New_York',
  leadMinutes: 20,
  slotCapacity: 10,
  ...over,
});
// Tuesday 2026-12-22, 12:00 in New York.
const NOON = new Date('2026-12-22T17:00:00Z');

describe('quoteOnlineOrder', () => {
  it('totals are the sum of the lines, with tax worked out per line (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            price: fc.integer({ min: 0, max: 500_000 }),
            ratePpm: fc.integer({ min: 0, max: 150_000 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.array(fc.record({ item: fc.nat(), quantity: fc.integer({ min: 1, max: 50 }) }), {
          minLength: 1,
          maxLength: 50,
        }),
        (items, cart) => {
          const menu = menuOf(items);
          const lines = cart.map((c) => ({
            menuItemId: uuid(100 + (c.item % items.length)),
            quantity: c.quantity,
            modifierOptionIds: [],
          }));
          const q = quoteOnlineOrder({ menu, lines, pickup: rules(), now: NOON });
          expect(q.problems).toEqual([]);
          expect(q.lines).toHaveLength(lines.length);
          for (const l of q.lines) {
            const it = items[Number(l.menuItemId.slice(-3)) - 100]!;
            expect(l.netMinor).toBe(it.price * l.quantity);
            expect(l.taxMinor).toBe(computeTax(l.netMinor, it.ratePpm).taxMinor);
            expect(l.netMinor + l.taxMinor).toBe(l.grossMinor);
          }
          expect(q.subtotalMinor).toBe(q.lines.reduce((s, l) => s + l.netMinor, 0));
          expect(q.taxMinor).toBe(q.lines.reduce((s, l) => s + l.taxMinor, 0));
          expect(q.totalMinor).toBe(q.lines.reduce((s, l) => s + l.grossMinor, 0));
        },
      ),
    );
  }, 30_000);

  it('prices modifiers from the menu and lists lines that no longer fit as problems', () => {
    const menu = menuOf([
      {
        price: 1_400,
        groups: [
          {
            id: uuid(200),
            name: 'Size',
            minSelect: 1,
            maxSelect: 1,
            options: [
              { id: uuid(201), name: 'Regular', priceDeltaMinor: 0 },
              { id: uuid(202), name: 'Large', priceDeltaMinor: 300 },
            ],
          },
        ],
      },
    ]);
    const q = quoteOnlineOrder({
      menu,
      lines: [
        {
          menuItemId: uuid(100),
          quantity: 2,
          modifierOptionIds: [uuid(202)],
          note: '  no onions ',
        },
        { menuItemId: uuid(100), quantity: 1, modifierOptionIds: [] },
        { menuItemId: uuid(199), quantity: 1, modifierOptionIds: [] },
      ],
      pickup: rules(),
      now: NOON,
    });
    expect(q.lines).toEqual([
      {
        index: 0,
        menuItemId: uuid(100),
        name: 'Item 0',
        quantity: 2,
        unitPriceMinor: 1_700,
        modifiers: [{ optionId: uuid(202), name: 'Large', priceDeltaMinor: 300 }],
        note: 'no onions',
        netMinor: 3_400,
        taxMinor: 302,
        grossMinor: 3_702,
      },
    ]);
    expect(q.problems).toEqual([
      { index: 1, menuItemId: uuid(100), code: 'MODIFIER_RULE', message: 'Choose 1 for Size' },
      {
        index: 2,
        menuItemId: uuid(199),
        code: 'ITEM_UNAVAILABLE',
        message: 'This item is not available right now',
      },
    ]);
    expect(q.totalMinor).toBe(3_702);
  });

  it('refuses an empty or oversized basket', () => {
    const menu = menuOf([{ price: 100 }]);
    const line = { menuItemId: uuid(100), quantity: 1, modifierOptionIds: [] };
    expect(() => quoteOnlineOrder({ menu, lines: [], pickup: rules(), now: NOON })).toThrow(
      /empty/,
    );
    expect(() =>
      quoteOnlineOrder({ menu, lines: Array(51).fill(line), pickup: rules(), now: NOON }),
    ).toThrow(/At most 50/);
    expect(() =>
      quoteOnlineOrder({ menu, lines: [{ ...line, quantity: 51 }], pickup: rules(), now: NOON }),
    ).toThrow(/Between 1 and 50/);
  });

  it('keeps the chosen pickup slot while it is free, else moves to the earliest', () => {
    const menu = menuOf([{ price: 100 }]);
    const lines = [{ menuItemId: uuid(100), quantity: 1, modifierOptionIds: [] }];
    const at = '2026-12-22T18:00:00.000Z'; // 13:00 local
    const kept = quoteOnlineOrder({ menu, lines, pickup: rules(), pickupAt: at, now: NOON });
    expect(kept).toMatchObject({ pickupAt: at, pickupMoved: false });
    const full = quoteOnlineOrder({
      menu,
      lines,
      pickup: rules({ taken: new Map([[at, 10]]) }),
      pickupAt: '2026-12-22T13:00:00-05:00',
      now: NOON,
    });
    expect(full).toMatchObject({ pickupAt: '2026-12-22T17:30:00.000Z', pickupMoved: true });
  });
});

describe('pickup slots', () => {
  it('starts after the lead time on the 15-minute grid and stays inside opening hours', () => {
    const slots = pickupSlots(rules(), NOON);
    // 12:00 + 20 minutes = 12:20, so the first slot is 12:30.
    expect(slots[0]).toEqual({
      startsAt: '2026-12-22T17:30:00.000Z',
      date: '2026-12-22',
      minute: 750,
    });
    expect(slots.every((s) => s.minute >= 690 && s.minute < 1320 && s.minute % 15 === 0)).toBe(
      true,
    );
    expect(slots).toHaveLength(MAX_PICKUP_SLOTS);
  });

  it('skips closed days, full slots and a day with no hours', () => {
    const evening = new Date('2026-12-23T02:30:00Z'); // 21:30 Tuesday local
    const slots = pickupSlots(
      rules({
        closedDays: ['2026-12-23'],
        weekly: [...OPEN_ALL_WEEK.filter((p) => p.weekday !== 4)],
      }),
      evening,
    );
    // 21:30 + 20 = 21:50: no slot left today, tomorrow is closed.
    expect(slots).toEqual([]);
    const taken = new Map([['2026-12-22T17:30:00.000Z', 10]]);
    expect(pickupSlots(rules({ taken }), NOON)[0]!.startsAt).toBe('2026-12-22T17:45:00.000Z');
  });

  it('gives slots in several periods a day and after midnight, from a period that opened the day before', () => {
    // Tuesday lunch 11:30-14:00 and late 22:00-02:00 (into Wednesday); Monday 20:00-01:00 (into Tuesday).
    const weekly = [
      { weekday: 2, opensMinute: 690, closesMinute: 840 },
      { weekday: 2, opensMinute: 1320, closesMinute: 1560 },
      { weekday: 1, opensMinute: 1200, closesMinute: 1500 },
    ];
    // 00:10 on Tuesday local: Monday's period still runs until 01:00.
    const lateMonday = new Date('2026-12-22T05:10:00Z');
    const slots = pickupSlots(rules({ weekly, leadMinutes: 0 }), lateMonday);
    const local = slots.map((s) => `${s.date} ${s.minute}`);
    expect(local.slice(0, 4)).toEqual([
      '2026-12-22 15',
      '2026-12-22 30',
      '2026-12-22 45',
      '2026-12-22 690',
    ]);
    // Lunch, then Tuesday night past midnight into Wednesday, nothing between.
    expect(local).toContain('2026-12-22 825');
    expect(local).not.toContain('2026-12-22 840');
    expect(local).toContain('2026-12-22 1320');
    expect(local).toContain('2026-12-23 0');
    expect(local).toContain('2026-12-23 105');
    expect(local).not.toContain('2026-12-23 120');
    expect(slots.map((s) => s.startsAt)).toEqual(slots.map((s) => s.startsAt).toSorted());
    expect(slots.find((s) => s.date === '2026-12-23' && s.minute === 0)!.startsAt).toBe(
      '2026-12-23T05:00:00.000Z',
    );
    // A closed Monday drops its late period, early Tuesday too; Tuesday's own periods stay.
    const closedMonday = pickupSlots(
      rules({ weekly, leadMinutes: 0, closedDays: ['2026-12-21'] }),
      lateMonday,
    );
    expect(closedMonday[0]).toMatchObject({ date: '2026-12-22', minute: 690 });
  });

  it('turns local times into instants across a daylight saving change', () => {
    expect(zonedInstant('2026-03-08', 12 * 60, 'America/New_York').toISOString()).toBe(
      '2026-03-08T16:00:00.000Z',
    );
    expect(zonedInstant('2026-03-07', 12 * 60, 'America/New_York').toISOString()).toBe(
      '2026-03-07T17:00:00.000Z',
    );
    expect(zonedInstant('2026-11-01', 23 * 60, 'America/Los_Angeles').toISOString()).toBe(
      '2026-11-02T07:00:00.000Z',
    );
  });
});

describe('open now', () => {
  const at = (iso: string) => new Date(iso);
  // Monday 2026-12-21 in New York (UTC-5): 11:30 to 15:00, and 18:00 to 02:00 the next day.
  const rules = {
    timezone: 'America/New_York',
    closedDays: [] as string[],
    weekly: [
      { weekday: 1, opensMinute: 690, closesMinute: 900 },
      { weekday: 1, opensMinute: 1080, closesMinute: 1560 },
    ],
  };

  it('follows the periods, past midnight too, and closed days', () => {
    expect(isOpenAt(rules, at('2026-12-21T16:29:00Z'))).toBe(false);
    expect(isOpenAt(rules, at('2026-12-21T16:30:00Z'))).toBe(true);
    expect(isOpenAt(rules, at('2026-12-21T20:00:00Z'))).toBe(false);
    expect(isOpenAt(rules, at('2026-12-22T06:59:00Z'))).toBe(true);
    expect(isOpenAt(rules, at('2026-12-22T07:00:00Z'))).toBe(false);
    // Closed on the Monday: its late period past midnight too. Closed on the Tuesday changes nothing for Monday night.
    expect(isOpenAt({ ...rules, closedDays: ['2026-12-21'] }, at('2026-12-22T06:00:00Z'))).toBe(
      false,
    );
    expect(isOpenAt({ ...rules, closedDays: ['2026-12-22'] }, at('2026-12-22T06:00:00Z'))).toBe(
      true,
    );
  });
});

describe('a basket priced without a pickup time', () => {
  it('is the same as the pickup quote, to the cent', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            price: fc.integer({ min: 1, max: 50_000 }),
            quantity: fc.integer({ min: 1, max: 20 }),
            ratePpm: fc.integer({ min: 0, max: 200_000 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (items) => {
          const menu = menuOf(items);
          const lines = items.map((it, i) => ({
            menuItemId: uuid(100 + i),
            quantity: it.quantity,
            modifierOptionIds: [],
          }));
          const basket = priceBasket({ menu, lines });
          expect(quoteOnlineOrder({ menu, lines, pickup: rules(), now: new Date() })).toMatchObject(
            basket,
          );
          expect(basket.totalMinor).toBe(basket.lines.reduce((s, l) => s + l.grossMinor, 0));
        },
      ),
    );
  });
});
