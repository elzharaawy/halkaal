import { beforeEach, describe, expect, it, vi } from 'vitest';

// The tablet was served by a Relay (remembered like after a reload).
vi.hoisted(() => localStorage.setItem('tably.onRelay', '1'));

import { newId } from '@tably/domain';
import type { Shift } from '@tably/domain';
import { fixtures } from './fixtures';
import { relayLink, session } from './api';
import { localDb } from './local-db';
import { drawer, flush, queue, refreshQueue, pos, setActor, dismissFailed } from './offline';
import { findItems, pressQuantity, quantityOf } from './quick-add';

/**
 * A stand-in for the venue Relay: it keeps orders, and like the real one remembers the first answer for each
 * command id. `mode` cuts the line before the request (down), after the Relay applied it (lost answer), or
 * makes it refuse an order for a table somebody else took.
 */
function fakeRelay(f: ReturnType<typeof fixtures>) {
  const orders = new Map<string, Record<string, unknown> & { lines: { id: string }[] }>();
  const answers = new Map<string, { status: number; body: unknown }>();
  const applied: string[] = [];
  const relay = {
    mode: 'up' as 'up' | 'down' | 'lost-answer' | 'table-taken',
    orders,
    applied,
    calls: [] as {
      method: string;
      path: string;
      commandId: string | null;
      occurredAt: string | null;
      tabletTime: string | null;
    }[],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = String(input).replace('/api/v1', '');
      const method = init.method ?? 'GET';
      const headers = new Headers(init.headers);
      const commandId = headers.get('x-command-id');
      if (relay.mode === 'down') throw new TypeError('Failed to fetch');
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status });
      relay.calls.push({
        method,
        path,
        commandId,
        occurredAt: headers.get('x-occurred-at'),
        tabletTime: headers.get('x-tablet-time'),
      });
      if (method === 'GET') {
        if (path.endsWith('/menu')) return json(200, f.menu);
        if (path.endsWith('/floor')) return json(200, f.floor);
        const order = orders.get(path.split('/')[2] ?? '');
        return order ? json(200, order) : json(404, { error: { code: 'NOT_FOUND', message: 'x' } });
      }
      const seen = commandId ? answers.get(commandId) : undefined;
      if (seen) {
        // The Relay remembers; the answer may still be lost on the way (both tries of one request).
        if (relay.mode === 'lost-answer') throw new TypeError('Failed to fetch');
        return json(seen.status, seen.body);
      }
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      let answer: { status: number; body: unknown };
      if (path === '/orders') {
        if (relay.mode === 'table-taken')
          answer = {
            status: 409,
            body: {
              error: { code: 'TABLE_OCCUPIED', message: 'That table already has an open order' },
            },
          };
        else {
          const order = { id: body.id, status: 'open', orderNumber: orders.size + 1, lines: [] };
          orders.set(String(body.id), order);
          applied.push(`open ${String(body.id)}`);
          answer = { status: 201, body: order };
        }
      } else if (path.endsWith('/lines')) {
        const order = orders.get(path.split('/')[2] ?? '');
        if (!order) answer = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x' } } };
        else {
          order.lines.push({ id: String(body.lineId) });
          applied.push(`line ${String(body.lineId)}`);
          answer = { status: 201, body: order };
        }
      } else answer = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x' } } };
      if (commandId) answers.set(commandId, answer);
      if (relay.mode === 'lost-answer') throw new TypeError('Failed to fetch');
      return json(answer.status, answer.body);
    }),
  );
  return relay;
}

const lineBody = (itemId: string) => ({
  version: 1,
  menuItemId: itemId,
  quantity: 1,
  modifierOptionIds: [],
  seat: null,
  course: 1,
});

beforeEach(async () => {
  await localDb.outbox.clear();
  await localDb.orders.clear();
  await localDb.meta.clear();
  await refreshQueue();
  session.set('staff-token');
  setActor('Marco Rossi');
  relayLink.report(200);
});

describe('the terminal’s offline queue', () => {
  it('keeps taking orders while the Relay is out of reach, and sends them with their command ids when it is back', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    // Seen while the Relay was up: the floor and the menu are saved on the tablet.
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);

    relay.mode = 'down';
    const order = await pos.openOrder({
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.one,
      covers: 2,
    });
    expect(order.orderNumber).toBe(0);
    const withLines = await pos.addLine(order.id, lineBody(f.water.id));
    const again = await pos.addLine(order.id, lineBody(f.water.id));
    expect(again.lines).toHaveLength(2);
    expect(again.totalMinor).toBe(660);
    expect(withLines.lines).toHaveLength(1);
    expect(queue.get().pending).toBe(3);
    await vi.waitFor(() => expect(relayLink.get().reachable).toBe(false), 3_000);

    // The floor and the order screen show the tablet's own copy; the table is taken here.
    const floor = await pos.floor(f.locationId);
    expect(floor.tables.find((t) => t.id === f.tables.one)?.order?.id).toBe(order.id);
    await expect(
      pos.openOrder({
        locationId: f.locationId,
        type: 'dine_in',
        tableId: f.tables.one,
        covers: 1,
      }),
    ).rejects.toMatchObject({ code: 'TABLE_OCCUPIED' });

    // The Relay is back: everything goes out once, oldest first, each under its own command id.
    relay.mode = 'up';
    relay.calls.length = 0;
    const startedFlushing = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flush();
    expect(queue.get().pending).toBe(0);
    const sent = relay.calls.filter((c) => c.method === 'POST');
    expect(sent.map((c) => c.path)).toEqual([
      '/orders',
      `/orders/${order.id}/lines`,
      `/orders/${order.id}/lines`,
    ]);
    expect(new Set(sent.map((c) => c.commandId)).size).toBe(3);
    // Each goes with the time it was made by the tablet's clock, and the tablet's clock at sending: the Relay
    // corrects for the difference and keeps both times.
    const madeAt = sent.map((c) => Date.parse(c.occurredAt ?? ''));
    expect(madeAt.every((t) => t < startedFlushing)).toBe(true);
    expect(madeAt).toEqual([...madeAt].sort((a, b) => a - b));
    for (const c of sent)
      expect(Date.parse(c.tabletTime ?? '')).toBeGreaterThanOrEqual(startedFlushing);
    expect(relay.orders.get(order.id)?.lines).toHaveLength(2);
    // The Relay's copy (with its number) is the one kept now.
    expect((await pos.order(order.id)).orderNumber).toBe(1);
  });

  it('adds 12 at once offline, found in the saved menu, and the floor shows the bill', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.one,
      covers: 2,
    });
    const [water] = findItems(await pos.menu(f.locationId), 'wat')!;
    const quantity = quantityOf(['1', '2'].reduce(pressQuantity, ''));
    const full = await pos.addLine(order.id, { ...lineBody(water!.id), quantity });
    // 12 x $3.00 and 10% tax.
    expect(full).toMatchObject({ totalMinor: 3960, lines: [{ quantity: 12 }] });
    const floor = await pos.floor(f.locationId);
    expect(floor.tables.find((t) => t.id === f.tables.one)?.order?.totalMinor).toBe(3960);
    relay.mode = 'up';
    await flush();
    expect(queue.get().pending).toBe(0);
  });

  it('applies nothing twice when the answer was lost on the way back', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({
      locationId: f.locationId,
      type: 'takeaway',
      covers: 1,
    });
    await pos.addLine(order.id, lineBody(f.water.id));

    // The Relay applies the first change, but the answer never arrives: the tablet cannot know.
    relay.mode = 'lost-answer';
    await flush();
    expect(queue.get().pending).toBe(2);
    expect(relay.applied).toHaveLength(1);

    relay.mode = 'up';
    await flush();
    await flush();
    expect(queue.get().pending).toBe(0);
    // One order, one line: the repeat of the first change was answered from the Relay's memory.
    expect(relay.applied.filter((a) => a.startsWith('open'))).toHaveLength(1);
    expect(relay.applied.filter((a) => a.startsWith('line'))).toHaveLength(1);
    expect(relay.orders.get(order.id)?.lines).toHaveLength(1);
  });

  it('keeps a change the Relay refuses in view, and does not send what depended on it', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.two,
      covers: 3,
    });
    await pos.addLine(order.id, lineBody(f.water.id));

    relay.mode = 'table-taken';
    await flush();
    const { pending, failed } = queue.get();
    expect(pending).toBe(0);
    expect(failed.map((x) => x.label)).toEqual(['Open table 2', '1× Water']);
    expect(failed[0]?.error).toContain('already has an open order');
    // The order the Relay never accepted is not kept as if it existed.
    expect(await localDb.orders.get(order.id)).toBeUndefined();

    for (const x of failed) await dismissFailed(x.id);
    expect(queue.get().failed).toHaveLength(0);
  });

  it('waits for a sign-in when its token has expired, and sends then', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    await pos.openOrder({ locationId: f.locationId, type: 'takeaway', covers: 1 });
    relay.mode = 'up';
    const fetchMock = vi.mocked(fetch);
    const real = fetchMock.getMockImplementation()!;
    let expired = true;
    fetchMock.mockImplementation(async (input, init) => {
      const auth = new Headers((init as RequestInit).headers).get('authorization');
      if ((init as RequestInit)?.method === 'POST' && expired && auth === 'Bearer staff-token')
        return new Response(JSON.stringify({ error: { code: 'UNAUTHORISED', message: 'x' } }), {
          status: 401,
        });
      return real(input, init);
    });
    await flush();
    expect(queue.get().pending).toBe(1);
    expired = false;
    session.set('fresh-token');
    session.set('fresh-token');
    await flush();
    expect(queue.get().pending).toBe(0);
  });

  /** This Relay's key pair, and the shift its drawer has open. */
  async function withDrawer() {
    const f = fixtures();
    const relay = fakeRelay(f);
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    );
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
    localStorage.setItem('tably.onRelay.approvalKey', btoa(String.fromCharCode(...spki)));
    const open = async (sealed: string) =>
      JSON.parse(
        new TextDecoder().decode(
          await crypto.subtle.decrypt(
            'RSA-OAEP',
            pair.privateKey,
            Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0)),
          ),
        ),
      ) as unknown;
    const shift = {
      id: newId(),
      status: 'open',
      countedAt: null,
      paidInMinor: 0,
      paidOutMinor: 0,
      movements: [] as { id: string; reason: string }[],
    };
    const categories = [{ id: newId(), name: 'Repairs' }];
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    let refuse = false;
    const real = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input).replace('/api/v1', '');
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status });
      if (relay.mode === 'up' && path.endsWith('/shift')) return json(200, { shift });
      if (relay.mode === 'up' && path.endsWith('/expense-categories'))
        return json(200, { categories });
      if (relay.mode === 'up' && (path.endsWith('/cash') || path.endsWith('/comps'))) {
        sent.push({ path, body: JSON.parse(String(init!.body)) });
        return refuse
          ? json(403, { error: { code: 'INVALID_PIN', message: 'That PIN is not right' } })
          : json(200, path.endsWith('/cash') ? shift : { id: path.split('/')[2], status: 'open' });
      }
      return real(input, init);
    });
    return { f, relay, open, shift, categories, sent, refuse: (on: boolean) => (refuse = on) };
  }
  const mia = { membershipId: newId(), pin: '4321', name: 'Mia Manager' };

  it('has the drawer at once when the Relay goes right after it was opened or closed here', async () => {
    const { f, relay, shift } = await withDrawer();
    relay.mode = 'down';
    const opened = { ...shift, locationId: f.locationId } as unknown as Shift;
    await drawer.changed(opened);
    expect((await drawer.current(f.locationId))?.id).toBe(shift.id);
    await drawer.changed({ ...opened, status: 'closed' });
    expect(await drawer.current(f.locationId)).toBeNull();
  });

  it('records a cash expense offline, with the PIN sealed, and sends it once when the Relay is back', async () => {
    const { f, relay, open, categories, sent } = await withDrawer();
    const now = (await drawer.current(f.locationId))!;
    await drawer.categories(f.locationId);
    relay.mode = 'down';
    const cash = {
      kind: 'out' as const,
      amountMinor: 4_500,
      reason: 'tap washer',
      category: (await drawer.categories(f.locationId))[0]!,
      label: 'Expense $45.00',
      approval: mia,
      commandId: newId(),
    };
    // Nobody's PIN: a manager's own sign-in is not enough offline.
    await expect(drawer.move(f.locationId, now, { ...cash, approval: null })).rejects.toMatchObject(
      { code: 'APPROVAL_REQUIRED' },
    );
    const after = await drawer.move(f.locationId, now, cash);
    expect(after.paidOutMinor).toBe(4_500);
    expect(after.movements[0]).toMatchObject({
      reason: 'Expense: Repairs · tap washer',
      approvedByName: 'Mia Manager',
    });
    expect((await drawer.current(f.locationId))!.paidOutMinor).toBe(4_500);
    const [kept] = await localDb.outbox.toArray();
    expect(JSON.stringify(kept)).not.toContain('4321');

    relay.mode = 'up';
    await flush();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({
      id: cash.commandId,
      amountMinor: 4_500,
      accountId: categories[0]!.id,
      reason: 'tap washer',
    });
    const { sealed } = sent[0]!.body.approval as { sealed: string };
    expect(await open(sealed)).toEqual({ m: mia.membershipId, p: '4321', c: cash.commandId });
    expect(queue.get()).toMatchObject({ pending: 0, failed: [] });
  });

  it('gives an item free offline; a refused PIN is shown and later changes still go', async () => {
    const { f, relay, sent, refuse } = await withDrawer();
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({ locationId: f.locationId, type: 'takeaway', covers: 1 });
    await pos.addLine(order.id, { ...lineBody(f.water.id), quantity: 2 });
    const { order: before } = await pos.send(order.id, 1);
    const free = {
      version: 1,
      lines: [{ lineId: before.lines[0]!.id, quantity: 1 }],
      reason: 'Long wait',
      label: 'Give 1× Water free',
      approval: mia,
      commandId: newId(),
    };
    const after = await pos.comp(order.id, free);
    expect(after).toMatchObject({ subtotalMinor: 300, taxMinor: 30, status: 'open' });
    await pos.addLine(order.id, lineBody(f.water.id));
    // The whole bill cannot go while something is unsent.
    await expect(
      pos.comp(order.id, { ...free, lines: undefined, commandId: newId() }),
    ).rejects.toMatchObject({ code: 'UNSENT_ITEMS' });

    relay.mode = 'up';
    refuse(true);
    const real = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).endsWith('/send')
        ? new Response('{"order":{},"ticketIds":[]}', { status: 200 })
        : real(input, init),
    );
    await flush();
    expect(sent).toHaveLength(1);
    expect(queue.get().failed.map((x) => x.label)).toEqual(['Give 1× Water free']);
    expect(relay.applied.filter((a) => a.startsWith('line'))).toHaveLength(2);
    // What stays to be read keeps no PIN, not even sealed.
    const [failed] = await localDb.outbox.toArray();
    expect(failed).toMatchObject({ status: 'failed', payload: { body: { reason: 'Long wait' } } });
    expect(JSON.stringify(failed)).not.toContain('sealed');
    for (const x of queue.get().failed) await dismissFailed(x.id);
  });

  it('gives a discount offline within the limit without a PIN, and above it with a sealed one', async () => {
    const { f, relay } = await withDrawer();
    const regular = {
      id: newId(),
      name: 'Regular guest',
      kind: 'percent' as const,
      value: 100_000,
      includesAlcohol: false,
    };
    const half = { ...regular, id: newId(), name: 'Staff meal', value: 500_000 };
    (f.menu as { discounts?: unknown }).discounts = {
      list: [regular, half],
      limit: { ppm: 100_000, maxMinor: 1_000 },
    };
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({ locationId: f.locationId, type: 'takeaway', covers: 1 });
    await pos.addLine(order.id, { ...lineBody(f.water.id), quantity: 4 });
    await pos.send(order.id, 1);
    const wanted = (d: typeof regular) => ({
      version: 1,
      lineId: null,
      discountId: d.id,
      kind: d.kind,
      value: d.value,
      reason: null as string | null,
      label: d.name,
      commandId: newId(),
    });
    const small = await pos.discount(order.id, { ...wanted(regular), approval: undefined });
    expect(small).toMatchObject({ subtotalMinor: 1_080, discountMinor: 120, taxMinor: 108 });
    expect(JSON.stringify(await localDb.outbox.toArray())).not.toContain('sealed');
    await expect(
      pos.discount(order.id, { ...wanted(half), approval: undefined }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    // A manager who is signed in enters a PIN too: their sign-in may have ended when the Relay hears of it.
    await expect(
      pos.discount(order.id, { ...wanted(half), reason: 'x', approval: null }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    const big = await pos.discount(order.id, { ...wanted(half), reason: 'Cold', approval: mia });
    expect(big).toMatchObject({ subtotalMinor: 600, discountMinor: 600 });
    expect(big.discount).toMatchObject({ approvedByName: 'Mia Manager', limit: null });
    expect(JSON.stringify(await localDb.outbox.toArray())).toContain('sealed');
    expect(await pos.undiscount(order.id, null, 1)).toMatchObject({ subtotalMinor: 1_200 });
  });

  it('keeps a bill given free offline open until the PIN is checked, and deletes the PIN then', async () => {
    const { f, relay, sent } = await withDrawer();
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.two,
      covers: 2,
    });
    await pos.addLine(order.id, lineBody(f.water.id));
    const { order: before } = await pos.send(order.id, 1);
    const free = { version: 1, reason: 'Long wait', label: 'Free', approval: mia };
    const given = await pos.comp(order.id, { ...free, commandId: newId() });
    expect(given).toMatchObject({ status: 'open', balanceMinor: 0 });
    // Its table is still taken, and nothing on the bill changes meanwhile.
    const table = (await pos.floor(f.locationId)).tables.find((t) => t.id === f.tables.two);
    expect(table?.order?.id).toBe(order.id);
    for (const change of [
      () => pos.closeFree(order.id, 1),
      () => pos.addLine(order.id, lineBody(f.water.id)),
      () => pos.cancel(order.id, 1),
    ])
      await expect(change()).rejects.toMatchObject({ code: 'WAITING_FOR_PIN' });
    expect(JSON.stringify(await localDb.outbox.toArray())).toContain('sealed');

    // The Relay refuses the PIN and keeps the alert: nothing of the change stays here, and the bill is as it was.
    relay.mode = 'up';
    const real = vi.mocked(fetch).getMockImplementation()!;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/send')) return json(200, { order: {}, ticketIds: [] });
      if (path.endsWith('/comps')) {
        sent.push({ path, body: {} });
        return json(403, {
          error: { code: 'INVALID_PIN', message: 'Incorrect PIN', details: { alertId: newId() } },
        });
      }
      if (path.endsWith(`/orders/${order.id}`) && !init?.body) return json(200, before);
      return real(input, init);
    });
    await flush();
    expect(sent).toHaveLength(1);
    expect(await localDb.outbox.toArray()).toEqual([]);
    expect(queue.get()).toMatchObject({ pending: 0, failed: [], unchecked: [], billsGiven: [] });
    const now = await pos.order(order.id);
    expect(now.status).toBe('open');
    expect(now.balanceMinor).toBe(before.balanceMinor);
    expect(now.balanceMinor).toBeGreaterThan(0);
  });

  it('cannot close a bill made free item by item offline until the PINs are checked', async () => {
    const { f, relay } = await withDrawer();
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    relay.mode = 'down';
    const order = await pos.openOrder({ locationId: f.locationId, type: 'takeaway', covers: 1 });
    await pos.addLine(order.id, lineBody(f.water.id));
    const { order: before } = await pos.send(order.id, 1);
    await pos.comp(order.id, {
      version: 1,
      lines: [{ lineId: before.lines[0]!.id, quantity: 1 }],
      reason: 'Long wait',
      label: 'Free',
      approval: mia,
      commandId: newId(),
    });
    await expect(pos.closeFree(order.id, 1)).rejects.toMatchObject({ code: 'WAITING_FOR_PIN' });
  });
});
