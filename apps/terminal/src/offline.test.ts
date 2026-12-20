import { beforeEach, describe, expect, it, vi } from 'vitest';

// The tablet was served by a Relay (remembered like after a reload).
vi.hoisted(() => localStorage.setItem('tably.onRelay', '1'));

import { fixtures } from './fixtures';
import { relayLink, session } from './api';
import { localDb } from './local-db';
import { flush, queue, refreshQueue, pos, setActor, dismissFailed } from './offline';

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
  relayLink.report(true);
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
    expect(relayLink.get().reachable).toBe(false);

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
});
