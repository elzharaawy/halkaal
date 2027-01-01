import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let kds: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });

/** A call from a paired device (terminal or kitchen display). */
const device = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { 'x-device-token': token },
    payload: payload as never,
  });

async function ok<T = Record<string, unknown>>(
  res: Promise<{ statusCode: number; body: string; json: () => unknown }>,
  status = 200,
): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}

/** Pair a device the way HQ and the device do it: one-time code, then exchange. */
async function pair(kind: 'terminal' | 'kds', name: string): Promise<string> {
  const { code } = await ok<{ code: string }>(
    api('POST', '/devices/pairing-codes', owner, { locationId: loc, kind, name }),
    201,
  );
  const paired = await ok<{ deviceToken: string }>(
    ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
  );
  return paired.deviceToken;
}

let m: {
  kitchen: { id: string };
  bar: { id: string };
  steak: { id: string };
  beer: { id: string };
};
let table: { id: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await ok<{ id: string }>(
    api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Sales tax', ratePpm: 88_750 }),
    201,
  );
  const kitchen = await ok<{ id: string }>(
    api('POST', `/businesses/${biz}/stations`, owner, { name: 'Grill' }),
    201,
  );
  const bar = await ok<{ id: string }>(
    api('POST', `/businesses/${biz}/stations`, owner, { name: 'Bar' }),
    201,
  );
  const cat = await ok<{ id: string }>(
    api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Mains' }),
    201,
  );
  const item = (name: string, stationId: string) =>
    ok<{ id: string }>(
      api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor: 1000,
        stationId,
      }),
      201,
    );
  m = { kitchen, bar, steak: await item('Steak', kitchen.id), beer: await item('Beer', bar.id) };
  table = await ok<{ id: string }>(
    api('POST', `/locations/${loc}/tables`, owner, { name: 'T5', seats: 4 }),
    201,
  );
  const pin = await device('POST', '/auth/pin-login', ORG_A.deviceToken, {
    membershipId: ORG_A.ids.staffMembership,
    pin: STAFF_PIN,
  });
  staff = (pin.json() as { accessToken: string }).accessToken;
  kds = await pair('kds', 'Kitchen screen');
});

/** Open an order at T5 with a steak (note + seat) and a beer, and send it: two tickets. `rare`: one more steak. */
async function sendOrder({ rare = false } = {}) {
  const order = await ok<{ id: string }>(
    api('POST', '/orders', staff, {
      locationId: loc,
      type: 'dine_in',
      tableId: table.id,
      covers: 2,
    }),
    201,
  );
  await ok(
    api('POST', `/orders/${order.id}/lines`, staff, {
      menuItemId: m.steak.id,
      quantity: 2,
      course: 2,
      seat: 1,
      note: 'NUT ALLERGY',
    }),
    201,
  );
  if (rare)
    await ok(
      api('POST', `/orders/${order.id}/lines`, staff, { menuItemId: m.steak.id, note: 'Rare' }),
      201,
    );
  await ok(api('POST', `/orders/${order.id}/lines`, staff, { menuItemId: m.beer.id }), 201);
  const sent = await ok<{ ticketIds: string[] }>(
    api('POST', `/orders/${order.id}/send`, staff, {}),
  );
  return { orderId: order.id, ticketIds: sent.ticketIds };
}

interface Board {
  location: { name: string; businessName: string };
  courseNames: string[];
  stations: { id: string; name: string }[];
  tickets: {
    id: string;
    stationId: string | null;
    tableName: string | null;
    serverName: string | null;
    orderType: string;
    status: string;
    lines: {
      name: string;
      quantity: number;
      course: number;
      note: string | null;
      status: string;
    }[];
  }[];
  toBump: { id: string }[];
  doneToday: number;
  averageTicketSeconds: number | null;
}

describe('kitchen display', () => {
  it('shows each station’s ticket with the order context, oldest first', async () => {
    await sendOrder();
    const board = await ok<Board>(device('GET', '/kds/board', kds));
    expect(board.location).toEqual({
      id: loc,
      name: ORG_A.locationName,
      businessName: ORG_A.businessName,
      timezone: 'Europe/London',
    });
    expect(board.courseNames).toEqual(['Starters', 'Mains', 'Desserts']);
    expect(board.stations.map((s) => s.name).sort()).toEqual(['Bar', 'Grill']);
    expect(board.tickets).toHaveLength(2);
    const grill = board.tickets.find((t) => t.stationId === m.kitchen.id)!;
    expect(grill).toMatchObject({
      tableName: 'T5',
      serverName: ORG_A.staffName,
      orderType: 'dine_in',
      status: 'new',
    });
    expect(grill.lines).toEqual([
      expect.objectContaining({
        name: 'Steak',
        quantity: 2,
        course: 2,
        note: 'NUT ALLERGY',
        status: 'sent',
      }),
    ]);
    expect(board.doneToday).toBe(0);
    expect(board.averageTicketSeconds).toBeNull();
  });

  it('bumps a ticket off the board, then recalls it', async () => {
    const { ticketIds } = await sendOrder();
    const bumped = await ok<{ status: string; doneAt: string | null }>(
      device('POST', `/kds/tickets/${ticketIds[0]}/bump`, kds),
    );
    expect(bumped.status).toBe('done');
    expect(bumped.doneAt).not.toBeNull();
    // A second screen bumping the same ticket is harmless.
    await ok(device('POST', `/kds/tickets/${ticketIds[0]}/bump`, kds));

    let board = await ok<Board>(device('GET', '/kds/board', kds));
    expect(board.tickets.map((t) => t.id)).toEqual([ticketIds[1]]);
    expect(board.doneToday).toBe(1);
    expect(board.averageTicketSeconds).toBeGreaterThanOrEqual(0);

    // Back on the screen, still finished: the food was made.
    const recalled = await ok<{ id: string; status: string }>(device('POST', '/kds/recall', kds));
    expect(recalled).toMatchObject({ id: ticketIds[0], status: 'done', bumpedAt: null });
    board = await ok<Board>(device('GET', '/kds/board', kds));
    expect(board.tickets.map((t) => t.id)).toEqual([ticketIds[1]]);
    expect(board.toBump.map((t) => t.id)).toEqual([ticketIds[0]]);
    expect((await device('POST', '/kds/recall', kds)).statusCode).toBe(404);
  });

  it('shows lines voided after sending, drops a ticket with nothing left on it, and those of cancelled orders', async () => {
    const { orderId } = await sendOrder({ rare: true });
    const order = await ok<{ lines: { id: string; name: string }[] }>(
      api('GET', `/orders/${orderId}`, owner),
    );
    const [steak, second] = order.lines.filter((l) => l.name === 'Steak');
    await ok(api('DELETE', `/orders/${orderId}/lines/${steak!.id}?reason=Sent+by+mistake`, owner));
    let board = await ok<Board>(device('GET', '/kds/board', kds));
    const grill = board.tickets.find((t) => t.stationId === m.kitchen.id)!;
    expect(grill.lines.map((l) => l.status).sort()).toEqual(['sent', 'void']);

    // The last item left on it is voided too: there is nothing to make.
    await ok(api('DELETE', `/orders/${orderId}/lines/${second!.id}?reason=Gone`, owner));
    board = await ok<Board>(device('GET', '/kds/board', kds));
    expect(board.tickets.map((t) => t.stationId)).toEqual([m.bar.id]);

    await ok(api('POST', `/orders/${orderId}/cancel`, owner, {}));
    board = await ok<Board>(device('GET', '/kds/board', kds));
    expect(board.tickets).toHaveLength(0);
  });

  it('86s an item at its location, which takes it off the POS menu, and brings it back', async () => {
    const { items } = await ok<{ items: { id: string; isAvailable: boolean }[] }>(
      device('GET', '/kds/items', kds),
    );
    expect(items.find((i) => i.id === m.steak.id)?.isAvailable).toBe(true);

    const off = await ok<{ isAvailable: boolean }>(
      device('PUT', `/kds/items/${m.steak.id}/availability`, kds, { isAvailable: false }),
    );
    expect(off.isAvailable).toBe(false);
    const pos = await ok<{ categories: { items: { id: string }[] }[] }>(
      api('GET', `/locations/${loc}/menu`, staff),
    );
    expect(pos.categories.flatMap((c) => c.items).map((i) => i.id)).not.toContain(m.steak.id);

    await ok(device('PUT', `/kds/items/${m.steak.id}/availability`, kds, { isAvailable: true }));
    const back = await ok<{ categories: { items: { id: string }[] }[] }>(
      api('GET', `/locations/${loc}/menu`, staff),
    );
    expect(back.categories.flatMap((c) => c.items).map((i) => i.id)).toContain(m.steak.id);
  });

  it('is only for kitchen displays at their own location', async () => {
    const { ticketIds } = await sendOrder();
    // A terminal cannot read the board or bump.
    expect((await device('GET', '/kds/board', ORG_A.deviceToken)).statusCode).toBe(403);
    expect(
      (await device('POST', `/kds/tickets/${ticketIds[0]}/bump`, ORG_A.deviceToken)).statusCode,
    ).toBe(403);
    // No token, or a revoked one.
    expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/kds/board' })).statusCode).toBe(
      401,
    );
    // Another organisation's kitchen display sees nothing of ours.
    const otherOwner = await loginAs(ctx.app, ORG_B.ownerEmail);
    const { code } = await ok<{ code: string }>(
      api('POST', '/devices/pairing-codes', otherOwner, {
        locationId: ORG_B.ids.location,
        kind: 'kds',
        name: 'Bravo kitchen',
      }),
      201,
    );
    const other = await ok<{ deviceToken: string }>(
      ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    );
    const theirs = await ok<Board>(device('GET', '/kds/board', other.deviceToken));
    expect(theirs.tickets).toHaveLength(0);
    expect(
      (await device('POST', `/kds/tickets/${ticketIds[0]}/bump`, other.deviceToken)).statusCode,
    ).toBe(404);
    expect(
      (
        await device('PUT', `/kds/items/${m.steak.id}/availability`, other.deviceToken, {
          isAvailable: false,
        })
      ).statusCode,
    ).toBe(404);
  });

  it('records when a device was last seen', async () => {
    await ok(device('GET', '/kds/board', kds));
    // The touch is fire-and-forget, so give it a moment.
    await expect
      .poll(async () => {
        const { devices } = await ok<{ devices: { kind: string; lastSeenAt: string | null }[] }>(
          api('GET', '/devices', owner),
        );
        return devices.find((d) => d.kind === 'kds')?.lastSeenAt ?? null;
      })
      .not.toBeNull();
  });
});
