import {
  isOldDrawer,
  paymentCheckState,
  tradingDay,
  type CashMovement,
  type Order,
  type PaymentCheck,
  type Shift,
} from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cashierScreen,
  checkNewOrderDrawer,
  checkPaymentCheck,
  closeFromHq,
  drawerDay,
  waitsForCheck,
} from './cash-control';
import { shiftReport, shiftView, type ShiftFacts } from './drawer';
import { PosError } from './errors';

const NEW_YORK = { timezone: 'America/New_York', dayRolloverHour: 4 };
const refusal = (fn: () => unknown): [number, string, string] | null => {
  try {
    fn();
    return null;
  } catch (e) {
    if (!(e instanceof PosError)) throw e;
    return [e.statusCode, e.code, e.message];
  }
};

describe('a drawer from an earlier trading day', () => {
  it('belongs to its trading day until the day rolls over, not until midnight', () => {
    // Thursday 19:02 in New York: until Friday 04:00 there.
    expect(drawerDay('2026-12-31T00:02:00.000Z', NEW_YORK)).toEqual({
      day: '2026-12-30',
      until: '2026-12-31T09:00:00.000Z',
    });
    // Opened at 01:30, still in the evening before's day: that day ends the same morning.
    expect(drawerDay('2026-12-31T06:30:00.000Z', NEW_YORK)).toEqual({
      day: '2026-12-30',
      until: '2026-12-31T09:00:00.000Z',
    });
  });

  it('is old exactly when the trading day has changed, whatever the clock does', () => {
    const places = [
      NEW_YORK,
      { timezone: 'America/Los_Angeles', dayRolloverHour: 0 },
      { timezone: 'Europe/London', dayRolloverHour: 5 },
      { timezone: 'Africa/Mogadishu', dayRolloverHour: 3 },
    ];
    const from = Date.parse('2026-01-01T00:00:00Z');
    fc.assert(
      fc.property(
        fc.constantFrom(...places),
        fc.integer({ min: 0, max: 366 * 24 * 60 }),
        fc.integer({ min: 0, max: 3 * 24 * 60 }),
        (place, openedMin, laterMin) => {
          const opened = new Date(from + openedMin * 60_000);
          const now = new Date(opened.getTime() + laterMin * 60_000);
          const day = (d: Date) => tradingDay(d, place.timezone, place.dayRolloverHour);
          // Two mornings a year have a 23 or 25 hour day: there the two may differ by that hour.
          const drawer = drawerDay(opened.toISOString(), place);
          const end = Date.parse(drawer.until);
          if (Math.abs(now.getTime() - end) <= 3_600_000) return true;
          return isOldDrawer(drawer, now) === day(now) > drawer.day;
        },
      ),
      { numRuns: 2_000 },
    );
    // Thousands of date formats: a busy GitHub machine went past Vitest's 5 seconds.
  }, 30_000);

  it('stops new orders with the day in words, and nothing else', () => {
    const drawer = drawerDay('2026-12-31T00:02:00.000Z', NEW_YORK);
    expect(refusal(() => checkNewOrderDrawer(drawer, new Date('2026-12-31T08:59:59Z')))).toBeNull();
    expect(refusal(() => checkNewOrderDrawer(null, new Date()))).toBeNull();
    const no = refusal(() => checkNewOrderDrawer(drawer, new Date('2026-12-31T09:00:00Z')));
    expect(no?.slice(0, 2)).toEqual([409, 'OLD_SHIFT_OPEN']);
    expect(no?.[2]).toMatch(/drawer from .*30.* is still open\. Count and close it/);
  });
});

describe('checking a payment a waiter took', () => {
  const said = (outcome: 'confirmed' | 'problem', byName: string, at: string): PaymentCheck => ({
    outcome,
    note: outcome === 'problem' ? 'Wrong amount' : null,
    byName,
    at,
  });
  it('waits only where the venue asks for it, and only when a waiter took it', () => {
    expect(waitsForCheck(true, ['pos:use', 'payments:take'])).toBe(true);
    expect(waitsForCheck(true, ['pos:use', 'payments:take', 'payments:confirm'])).toBe(false);
    expect(waitsForCheck(false, ['pos:use'])).toBe(false);
    expect(waitsForCheck(undefined, ['pos:use'])).toBe(false);
  });

  it('is confirmed once; a problem is reported once and may be confirmed later', () => {
    const none = paymentCheckState(true, []);
    const problem = paymentCheckState(true, [said('problem', 'Ana', '2026-12-31T10:00:00Z')]);
    const both = paymentCheckState(true, [
      said('confirmed', 'Mia', '2026-12-31T11:00:00Z'),
      said('problem', 'Ana', '2026-12-31T10:00:00Z'),
    ]);
    expect([none?.status, problem?.status, both?.status]).toEqual([
      'to_check',
      'problem',
      'confirmed',
    ]);
    const code = (...args: Parameters<typeof checkPaymentCheck>) =>
      refusal(() => checkPaymentCheck(...args))?.slice(0, 2) ?? 'fine';
    expect(code(none, 'confirmed', false)).toBe('fine');
    expect(code(none, 'problem', false)).toBe('fine');
    expect(code(problem, 'confirmed', false)).toBe('fine');
    expect(code(problem, 'problem', false)).toEqual([409, 'ALREADY_CHECKED']);
    expect(code(both, 'confirmed', false)).toEqual([409, 'ALREADY_CHECKED']);
    expect(code(both, 'problem', false)).toEqual([409, 'ALREADY_CHECKED']);
    expect(code(none, 'confirmed', true)).toEqual([403, 'OWN_PAYMENT']);
    expect(code(paymentCheckState(false, []), 'confirmed', false)).toEqual([
      409,
      'NOTHING_TO_CHECK',
    ]);
    expect(refusal(() => checkPaymentCheck(both, 'confirmed', false))?.[2]).toContain('Mia');
  });
});

const OPEN: ShiftFacts = {
  id: 'shift',
  locationId: 'loc',
  drawerName: 'Drawer 1',
  status: 'open',
  openingFloatMinor: 15_000,
  openedByName: 'Marco Rossi',
  openedAt: '2026-12-31T14:00:00.000Z',
  countedAt: null,
  countedByName: null,
  expectedMinor: null,
  countedMinor: null,
  differenceMinor: null,
  countDetail: null,
  closedByName: null,
  closeApprovedByName: null,
  closedAt: null,
};

describe('the cashier screen', () => {
  const movements: CashMovement[] = [
    {
      id: 'm1',
      kind: 'in',
      amountMinor: 2_000,
      reason: 'Change',
      createdByName: 'Marco Rossi',
      approvedByName: null,
      createdAt: '2026-12-31T15:00:00.000Z',
    },
    {
      id: 'm2',
      kind: 'out',
      amountMinor: 500,
      reason: 'Milk',
      createdByName: 'Marco Rossi',
      approvedByName: 'Ana Costa',
      createdAt: '2026-12-31T16:00:00.000Z',
    },
  ];
  const cash = {
    cashSalesMinor: 4_100,
    cashTipsMinor: 300,
    cashRefundsMinor: 1_000,
    paidInMinor: 2_000,
    paidOutMinor: 500,
    expectedMinor: 19_900,
  };
  const money = [
    { kind: 'payment', method: 'cash', amountMinor: 4_100, tipMinor: 300 },
    { kind: 'payment', method: 'card', amountMinor: 2_500, tipMinor: 0 },
    { kind: 'payment', method: 'card', amountMinor: 1_500, tipMinor: 200 },
    { kind: 'refund', method: 'cash', amountMinor: 1_000, tipMinor: 0 },
  ] as const;
  const bill = (id: string, balanceMinor: number, openedAt: string) =>
    ({
      id,
      orderNumber: 1,
      type: 'dine_in',
      tableName: id,
      openedByName: 'Marco Rossi',
      serverName: 'Nora',
      covers: 2,
      openedAt,
      totalMinor: 3_000,
      paidMinor: 3_000 - balanceMinor,
      balanceMinor,
    }) as unknown as Order;
  const screen = (shown: boolean, shift: Shift | null = shiftView(OPEN, cash, movements, true)) =>
    cashierScreen({
      shift,
      drawer: shift ? drawerDay(OPEN.openedAt, NEW_YORK) : null,
      now: new Date('2026-12-31T18:00:00Z'),
      money,
      open: [
        bill('12', 1_200, '2026-12-31T17:00:00.000Z'),
        bill('4', 3_000, '2026-12-31T16:30:00.000Z'),
        bill('free', 0, '2026-12-31T16:00:00.000Z'),
      ],
      shown,
    });

  it('has the X report’s figures once Show is pressed', () => {
    const s = screen(true);
    const x = shiftReport({
      shift: shiftView(OPEN, cash, movements, true),
      businessName: 'B',
      locationName: 'L',
      timezone: NEW_YORK.timezone,
      from: OPEN.openedAt,
      to: '2026-12-31T18:00:00.000Z',
      paid: [],
      money,
      refundParts: [],
      voids: [],
    });
    expect(s.payments).toEqual(
      x.payments.map(({ method, count, amountMinor, tipMinor }) => ({
        method,
        count,
        amountMinor,
        tipMinor,
      })),
    );
    expect(s.totals).toEqual({
      takenMinor: 8_100 + 500 - 1_000,
      tipsMinor: 500,
      refundedMinor: 1_000,
      paidInMinor: 2_000,
      paidOutMinor: 500,
      expectedMinor: 19_900,
      unpaidMinor: 4_200,
    });
    expect([s.shift?.day, s.shift?.old]).toEqual(['2026-12-31', false]);
    // Longest waiting first; a bill with nothing left to pay is not on it.
    expect(s.unpaid.map((o) => [o.tableName, o.balanceMinor, o.waiterName])).toEqual([
      ['4', 3_000, 'Nora'],
      ['12', 1_200, 'Nora'],
    ]);
  });

  it('has no total anywhere in the answer before that', () => {
    const s = screen(false);
    expect(s.totals).toBeNull();
    expect(s.payments.map((p) => [p.method, p.count, p.amountMinor, p.tipMinor])).toEqual([
      ['cash', 1, null, null],
      ['card', 2, null, null],
    ]);
    expect(s.refunds).toEqual([{ method: 'cash', count: 1, amountMinor: null }]);
    const text = JSON.stringify(s);
    for (const secret of [19_900, 7_600, 8_100, 4_000, 4_200])
      expect(text).not.toContain(`:${secret}`);
    // Nor what the drawer should hold, under any name.
    expect(text).not.toContain('expectedMinor');
  });

  it('without an open drawer still lists the bills to be paid', () => {
    const s = screen(true, null);
    expect([s.shift, s.payments, s.movements]).toEqual([null, expect.any(Array), []]);
    expect(s.totals?.expectedMinor).toBe(0);
    expect(s.unpaid).toHaveLength(2);
  });
});

describe('closing a drawer from HQ', () => {
  const now = new Date('2026-12-31T20:00:00.000Z');
  const seen = { expectedMinor: 20_000, countedMinor: null };
  const close = (
    shift: ShiftFacts,
    expected: number,
    countedMinor: number,
    was: { expectedMinor: number; countedMinor: number | null } = seen,
  ) => closeFromHq(shift, expected, { countedMinor, seen: was }, 'Olive Owner', now);
  const COUNTED: ShiftFacts = {
    ...OPEN,
    countedAt: '2026-12-31T19:00:00.000Z',
    countedByName: 'Marco Rossi',
    expectedMinor: 20_000,
    countedMinor: 19_750,
    differenceMinor: -250,
    countDetail: { '10000': 1 },
  };

  it('counts and closes it with the difference and the name of who did', () => {
    const { recounted, closing } = close(OPEN, 20_000, 19_400);
    expect(recounted).toBe(true);
    expect(closing).toEqual({
      status: 'closed',
      countedAt: now.toISOString(),
      countedByName: 'Olive Owner',
      expectedMinor: 20_000,
      countedMinor: 19_400,
      differenceMinor: -600,
      countDetail: null,
      closedAt: now.toISOString(),
      closedByName: 'Olive Owner',
      closeApprovedByName: null,
    });
  });

  it('keeps the count made on the till, unless another amount was typed', () => {
    const was = { expectedMinor: 20_000, countedMinor: 19_750 };
    const same = close(COUNTED, 20_000, 19_750, was);
    expect(same.recounted).toBe(false);
    expect(same.closing).toMatchObject({
      countedByName: 'Marco Rossi',
      countedAt: COUNTED.countedAt,
      countDetail: { '10000': 1 },
      differenceMinor: -250,
      closedByName: 'Olive Owner',
    });
    const other = close(COUNTED, 20_000, 20_000, was);
    expect(other.recounted).toBe(true);
    expect(other.closing).toMatchObject({
      countedByName: 'Olive Owner',
      countDetail: null,
      differenceMinor: 0,
    });
  });

  it('refuses when it is closed already, took cash, or was counted since HQ looked', () => {
    const closed = { ...COUNTED, status: 'closed' as const, closedByName: 'Ana Costa' };
    const code = (fn: () => unknown) => refusal(fn)?.slice(0, 2);
    expect(code(() => close(closed, 20_000, 1))).toEqual([409, 'SHIFT_CLOSED']);
    expect(refusal(() => close(closed, 20_000, 1))?.[2]).toContain('Ana Costa');
    expect(code(() => close(OPEN, 21_250, 20_000))).toEqual([409, 'DRAWER_CHANGED']);
    expect(refusal(() => close(OPEN, 21_250, 20_000))?.[2]).toContain('$212.50');
    expect(refusal(() => close(COUNTED, 20_000, 20_000))?.slice(1)).toEqual([
      'DRAWER_CHANGED',
      expect.stringContaining('$197.50'),
    ]);
  });
});
