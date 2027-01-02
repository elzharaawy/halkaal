import { beforeEach, describe, expect, it, vi } from 'vitest';

// The tablet was served by a Relay (remembered like after a reload).
vi.hoisted(() => localStorage.setItem('tably.onRelay', '1'));

import { newId } from '@tably/domain';
import type { Shift } from '@tably/domain';
import { fixtures } from './fixtures';
import { api, deviceToken, relayLink, session } from './api';
import { localDb } from './local-db';
import {
  clockOps,
  drawer,
  flush,
  queue,
  refreshQueue,
  openAgain,
  pos,
  setActor,
  dismissFailed,
  setAside,
  sweepOrders,
} from './offline';
import type { PosItem } from './selection';
import {
  addItem,
  draftKey,
  drafts,
  emptyDraft,
  isEmpty,
  setDetails,
  setType,
  type DraftDiscount,
} from './draft';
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
    /** Bills that are held since the PC was paired again (`held-bills.ts`), by their id, and the code they answer. */
    held: new Map<string, string>(),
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
        const why = relay.held.get(path.split('/')[2] ?? '');
        if (order && why)
          return json(200, { ...order, hold: { why: 'compare', message: 'Not compared yet' } });
        return order ? json(200, order) : json(404, { error: { code: 'NOT_FOUND', message: 'x' } });
      }
      const seen = commandId ? answers.get(commandId) : undefined;
      if (seen) {
        // The Relay remembers; the answer may still be lost on the way (both tries of one request).
        if (relay.mode === 'lost-answer') throw new TypeError('Failed to fetch');
        return json(seen.status, seen.body);
      }
      const code = relay.held.get(path.split('/')[2] ?? '');
      if (code) return json(409, { error: { code, message: 'Not compared yet' } });
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      let answer: { status: number; body: unknown };
      if (path === '/orders' || path === '/orders/place') {
        if (relay.mode === 'table-taken')
          answer = {
            status: 409,
            body: {
              error: { code: 'TABLE_OCCUPIED', message: 'That table already has an open order' },
            },
          };
        else {
          const order = {
            id: body.id,
            status: 'open',
            orderNumber: orders.size + 1,
            openedAt: headers.get('x-occurred-at') ?? new Date().toISOString(),
            version: 1,
            discount: body.discount ?? null,
            lines: ((body.lines ?? []) as { id: string }[]).map((l) => ({ ...l })),
          };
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
      } else if (method === 'PATCH' && orders.has(path.split('/')[2] ?? '')) {
        const order = Object.assign(orders.get(path.split('/')[2]!)!, body);
        answer = { status: 200, body: order };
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

  it('keeps a change to a bill the Relay holds until it may be changed again; other bills go on', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    const at = (tableId: string) =>
      pos.openOrder({ locationId: f.locationId, type: 'dine_in', tableId, covers: 2 });
    relay.mode = 'down';
    const [old, other] = [await at(f.tables.one), await at(f.tables.two)];
    await pos.addLine(old.id, lineBody(f.water.id));
    await pos.addLine(old.id, lineBody(f.water.id));
    await pos.addLine(other.id, lineBody(f.water.id));

    relay.mode = 'up';
    relay.held.set(old.id, 'BILL_NOT_COMPARED');
    await flush();
    expect(queue.get()).toMatchObject({ pending: 2, orderIds: [old.id], failed: [] });
    expect(relay.orders.get(other.id)!.lines).toHaveLength(1);
    // The till says why, and nothing more is put on it meanwhile.
    expect((await pos.order(old.id)).hold).toEqual({ why: 'compare', message: 'Not compared yet' });
    await expect(pos.addLine(old.id, lineBody(f.water.id))).rejects.toMatchObject({
      code: 'BILL_NOT_COMPARED',
      message: 'Not compared yet',
    });
    relay.held.set(old.id, 'BILL_CONFLICT');
    await flush();
    expect((await pos.order(old.id)).hold?.why).toBe('conflict');
    expect(queue.get()).toMatchObject({ pending: 2, failed: [] });

    relay.held.clear();
    await flush();
    expect(queue.get()).toMatchObject({ pending: 0, orderIds: [], failed: [] });
    expect(relay.orders.get(old.id)!.lines).toHaveLength(2);
    expect((await pos.order(old.id)).hold ?? null).toBeNull();
  });

  it('puts nothing on a held bill while it is cut off from the Relay, and says so when the bill is gone', async () => {
    const f = fixtures();
    const relay = fakeRelay(f);
    await pos.menu(f.locationId);
    await pos.floor(f.locationId);
    const o = await pos.openOrder({
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.one,
      covers: 2,
    });
    relay.held.set(o.id, 'BILL_NOT_COMPARED');
    await pos.order(o.id);
    relay.mode = 'down';
    await expect(pos.addLine(o.id, lineBody(f.water.id))).rejects.toMatchObject({
      code: 'BILL_NOT_COMPARED',
    });
    expect(queue.get().pending).toBe(0);

    // A change to one that a manager settled without it does not wait for ever.
    const gone = await pos.openOrder({
      locationId: f.locationId,
      type: 'dine_in',
      tableId: f.tables.two,
      covers: 2,
    });
    await pos.addLine(gone.id, lineBody(f.water.id));
    relay.mode = 'up';
    relay.held.set(gone.id, 'BILL_SETTLED');
    await flush();
    expect(queue.get()).toMatchObject({ pending: 0, failed: [{ label: '1× Water' }] });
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

  describe('a whole order from the Order taking screen', () => {
    const key = (f: ReturnType<typeof fixtures>) => draftKey(f.locationId, 'marco');
    /** Two waters and a large pizza for table 1. */
    const take = (f: ReturnType<typeof fixtures>, discount: DraftDiscount | null = null) => {
      const [pizza, water] = f.menu.categories[0]!.items as [PosItem, PosItem];
      const how = { quantity: 2, seat: null, course: 1, note: null };
      const d = addItem(emptyDraft(key(f)), f.menu, water, [], how);
      return setDetails(
        addItem(d, f.menu, pizza, [f.size.id], { ...how, quantity: 1, note: 'No basil' }),
        { tableId: f.tables.one, discount },
      );
    };
    const plain = { totalMinor: 1_980, reason: null, approval: undefined, discountLabel: '' };
    const half: DraftDiscount = { discountId: null, kind: 'percent', value: 500_000, reason: null };

    beforeEach(() => localDb.drafts.clear());

    it('is one request while the Relay answers, and one order after a lost answer', async () => {
      const f = fixtures();
      const relay = fakeRelay(f);
      await pos.menu(f.locationId);
      await pos.floor(f.locationId);
      const first = take(f);
      await pos.place(first, f.locationId, plain);
      expect(relay.calls.filter((c) => c.method === 'POST')).toMatchObject([
        { path: '/orders/place', commandId: first.commandId, occurredAt: null },
      ]);

      // The Relay makes the order, its answer never arrives: the tablet keeps the same command and sends it again.
      const second = setDetails(take(f), { tableId: f.tables.two });
      relay.mode = 'lost-answer';
      const order = await pos.place(second, f.locationId, plain);
      expect(order).toMatchObject({ id: second.orderId, totalMinor: 1_980 });
      relay.mode = 'up';
      await flush();
      expect(queue.get()).toMatchObject({ pending: 0, failed: [] });
      expect(relay.applied).toEqual([`open ${first.orderId}`, `open ${second.orderId}`]);
    });

    it('is taken without the Relay as one change, and goes out with the time it was taken', async () => {
      const f = fixtures();
      const relay = fakeRelay(f);
      await pos.menu(f.locationId);
      await pos.floor(f.locationId);
      relay.mode = 'down';
      const draft = take(f);
      const order = await pos.place(draft, f.locationId, plain);
      expect(order).toMatchObject({ orderNumber: 0, subtotalMinor: 1_800, totalMinor: 1_980 });
      expect(order.lines.map((l) => [l.name, l.quantity, l.status, l.note])).toEqual([
        ['Water', 2, 'sent', null],
        ['Margherita', 1, 'sent', 'No basil'],
      ]);
      expect(queue.get().pending).toBe(1);
      const floor = await pos.floor(f.locationId);
      expect(floor.tables.find((t) => t.id === f.tables.one)?.order?.id).toBe(draft.orderId);
      // Its table is taken here too; and the same draft again is the same order.
      await expect(pos.place(take(f), f.locationId, plain)).rejects.toMatchObject({
        code: 'TABLE_OCCUPIED',
      });
      expect((await pos.place(draft, f.locationId, plain)).id).toBe(draft.orderId);
      expect(queue.get().pending).toBe(1);

      relay.mode = 'up';
      relay.calls.length = 0;
      await flush();
      const sent = relay.calls.filter((c) => c.method === 'POST');
      expect(sent).toMatchObject([{ path: '/orders/place', commandId: draft.commandId }]);
      expect(Date.parse(sent[0]!.occurredAt ?? '')).toBeLessThanOrEqual(Date.now());
      expect(relay.orders.get(draft.orderId)?.lines.map((l) => l.id)).toEqual(
        draft.lines.map((l) => l.id),
      );
    });

    it('takes a delivery without the Relay, and forgets it a week after it was sent', async () => {
      const f = fixtures();
      const relay = fakeRelay(f);
      await pos.menu(f.locationId);
      await pos.floor(f.locationId);
      relay.mode = 'down';
      const delivery = { name: 'Lucia Rossi', phone: '212 555 0100', address: '5 Bank Street' };
      const draft = setDetails(setType(take(f), 'delivery'), { delivery });
      const order = await pos.place(draft, f.locationId, plain);
      expect(order).toMatchObject({ type: 'delivery', tableName: null, delivery });
      const moved = { ...delivery, address: '7 Bank Street' };
      await pos.updateOrder(order.id, { delivery: moved });
      const kept = (await localDb.outbox.toArray()).map((i) => i.payload as { label: string });
      expect(kept.map((c) => c.label)).toEqual(['Delivery order', 'Delivery details']);
      expect(kept).toMatchObject([{ body: { delivery } }, { body: { delivery: moved } }]);

      // A week on it still waits to be sent: it stays. Once it was sent, it goes.
      const later = Date.now() + 8 * 86_400_000;
      await sweepOrders(later);
      expect((await localDb.orders.get(order.id))?.order.delivery).toEqual(moved);
      relay.mode = 'up';
      await flush();
      expect(queue.get()).toMatchObject({ pending: 0, failed: [] });
      await sweepOrders();
      expect(await localDb.orders.get(order.id)).toBeDefined();
      await sweepOrders(later);
      expect(await localDb.orders.get(order.id)).toBeUndefined();
    });

    it('asks for the PIN of its discount before it keeps anything, and sends the discount after it', async () => {
      const { f, relay } = await withDrawer();
      await pos.menu(f.locationId);
      await pos.floor(f.locationId);
      relay.mode = 'down';
      const draft = take(f, half);
      const given = { totalMinor: 990, reason: 'Long wait', discountLabel: 'Half price' };
      for (const approval of [undefined, null])
        await expect(pos.place(draft, f.locationId, { ...given, approval })).rejects.toMatchObject({
          code: 'APPROVAL_REQUIRED',
        });
      expect(await localDb.outbox.count()).toBe(0);

      const order = await pos.place(draft, f.locationId, { ...given, approval: mia });
      expect(order).toMatchObject({ subtotalMinor: 900, discountMinor: 900, totalMinor: 990 });
      const kept = (await localDb.outbox.toArray()).map((i) => i.payload as { path: string });
      expect(kept.map((p) => p.path)).toEqual([
        '/orders/place',
        `/orders/${draft.orderId}/discount`,
      ]);
      // The PIN is nowhere to be read, and the order goes without the discount.
      expect(JSON.stringify(kept)).not.toContain('4321');
      expect(JSON.stringify(kept[1])).toContain('sealed');
      expect(kept[0]).not.toHaveProperty('body.discount');
    });

    it('can be opened again as a new order when the Relay refuses it', async () => {
      const f = fixtures();
      const relay = fakeRelay(f);
      await pos.menu(f.locationId);
      await pos.floor(f.locationId);
      relay.mode = 'down';
      const draft = take(f);
      await pos.place(draft, f.locationId, plain);
      await pos.addLine(draft.orderId, lineBody(f.water.id));
      relay.mode = 'table-taken';
      await flush();
      const [refused, later] = queue.get().failed;
      expect(refused).toMatchObject({ label: 'Order for table 1', again: true });
      expect(later).toMatchObject({ again: false });

      // Not while they are taking another order.
      const other = setDetails(take(f), { tableId: f.tables.two });
      await drafts.save(other);
      expect(await openAgain(refused!.id, key(f))).toBe(false);
      expect(await drafts.load(key(f))).toEqual(other);
      await drafts.clear(key(f));

      expect(await openAgain(refused!.id, key(f))).toBe(true);
      const again = await drafts.load(key(f));
      expect(again.orderId).not.toBe(draft.orderId);
      expect(again.lines.map((l) => [l.name, l.quantity, l.note])).toEqual([
        ['Water', 2, null],
        ['Margherita', 1, 'No basil'],
      ]);
      // What was added to it later is still listed as not saved.
      expect(queue.get().failed.map((x) => x.id)).toEqual([later!.id]);
      await dismissFailed(later!.id);
    });
  });
});

describe('a tablet that is not paired any more', () => {
  /** The Relay after HQ revoked this tablet: whatever it asks, it is refused. */
  const refuses = (code = 'DEVICE_REVOKED') => {
    const sent: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit = {}) => {
        sent.push(`${init.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`);
        return new Response(JSON.stringify({ error: { code, message: 'Revoked in HQ' } }), {
          status: 401,
        });
      }),
    );
    return sent;
  };
  /** An order of two items and a clock-in, made while the Relay was out of reach. */
  async function offlineWork() {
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
    await pos.addLine(order.id, lineBody(f.water.id));
    await vi.waitFor(() => expect(relayLink.get().reachable).toBe(false), 3_000);
    // Nora clocks in, as the tablet last saw her clock.
    const clock = {
      membershipId: 'nora',
      jobRoles: [],
      open: null,
      today: [],
      tradingDay: '2027-01-02',
      week: [],
    };
    const asOf = new Date().toISOString();
    await localDb.meta.put({ key: 'clock:nora', value: JSON.stringify({ state: clock, asOf }) });
    await clockOps.clockIn({ membershipId: 'nora' }, null);
    return { f, order };
  }

  it('hears it once, whoever asked, and is not told that only the session ended', async () => {
    deviceToken.set('bar-tablet');
    const lost = vi.fn();
    const signedOut = vi.fn();
    deviceToken.onLost(lost);
    session.onUnauthorised(signedOut);
    refuses();
    await expect(api.staff()).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    expect(lost).toHaveBeenLastCalledWith('revoked');
    await expect(api.order(newId())).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    expect(signedOut).not.toHaveBeenCalled();
    // The cloud, and a Relay from before this, do not say why.
    refuses('DEVICE_UNAUTHORIZED');
    await expect(api.staff()).rejects.toMatchObject({ status: 401 });
    expect(lost).toHaveBeenLastCalledWith('unknown');
    // A session that ended is still just that.
    lost.mockClear();
    refuses('UNAUTHORIZED');
    await expect(api.order(newId())).rejects.toMatchObject({ status: 401 });
    expect(signedOut).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
    // An answer to the pairing it had before says nothing about the one it has now.
    const { promise, resolve } = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => promise);
    const late = api.staff();
    deviceToken.set('bar-tablet-again');
    resolve(new Response(JSON.stringify({ error: { code: 'DEVICE_REVOKED' } }), { status: 401 }));
    await expect(late).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    expect(lost).not.toHaveBeenCalled();
    // What still asks once the pairing is gone is refused too: that does not change why it went.
    deviceToken.clear('revoked');
    vi.stubEnv('DEV', false);
    refuses('DEVICE_UNAUTHORIZED');
    await expect(api.staff()).rejects.toMatchObject({ status: 401 });
    vi.unstubAllEnvs();
    expect(lost).not.toHaveBeenCalled();
    expect(deviceToken.unpaired()).toBe('revoked');
  });

  it('sends nothing it still had, now or after it is paired again; each change is listed until it is read', async () => {
    const { f, order } = await offlineWork();
    expect(queue.get().pending).toBe(3);
    const key = draftKey(f.locationId, newId());
    await drafts.save(
      addItem(emptyDraft(key), f.menu, f.water as unknown as PosItem, [], {
        quantity: 1,
        seat: null,
        course: 1,
        note: null,
      }),
    );

    refuses();
    relayLink.report(200);
    await flush();
    await setAside();
    expect(queue.get()).toMatchObject({ pending: 0, orderIds: [] });
    expect(queue.get().failed.map((c) => c.label)).toEqual([
      'Open table 1',
      '1× Water',
      'Clock in',
    ]);
    expect(queue.get().failed[0]!.error).toMatch(/not sent/);

    // Its own copies with those changes in them go: what is true is on the Relay.
    expect(await localDb.orders.count()).toBe(0);
    expect(await localDb.meta.get('clock:nora')).toBeUndefined();

    // Paired again, and somebody else signs in: nothing goes out in their name.
    const relay = fakeRelay(f);
    session.set('another-persons-token');
    await flush();
    expect(relay.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    expect(relay.orders.has(order.id)).toBe(false);
    // The order that was being taken is still on the tablet.
    expect(isEmpty(await drafts.load(key))).toBe(false);
    for (const c of queue.get().failed) await dismissFailed(c.id);
    expect(queue.get().failed).toEqual([]);
  });
});
