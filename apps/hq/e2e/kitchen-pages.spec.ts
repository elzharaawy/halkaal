import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { HqKitchenBoard } from '@tably/domain';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { e2eMenu, type E2eItems } from './menu';
import { openPage } from './nav';
import { backdateRelay, backdateTicket, purgeLocations } from './purge';

// HQ's three kitchen pages (docs/design/kitchen), each time at a venue of the test's own: without a Relay, where HQ changes
// the tickets itself, and with a real one (its own SQLite file, paired with the real API), which HQ asks.

const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const RELAY_PORT = Number(process.env.E2E_RELAY_PORT ?? 4110);
const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const PIN = '2468';

/** Pictures: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
};

test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

type Headers = Record<string, string>;
interface Sent {
  id: string;
  orderNumber: number;
  version: number;
  lines: { id: string; name: string; ticketId: string; kitchen: { servedByName: string } | null }[];
}

/** A venue with tables, a waiter, a till and a kitchen screen, and HQ open on it. */
async function venueOf(request: APIRequestContext, page: Page, what: string) {
  const started = new Date();
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner: Headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    url: string,
    data?: object,
    headers: Headers = owner,
  ) => {
    const r = await request[method](url.startsWith('http') ? url : `${API}${url}`, {
      headers,
      ...(data ? { data } : {}),
    });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const { locations } = await call('get', '/locations');
  const run = Date.now().toString(36).slice(-4);
  const name = `E2E ${what} ${run}`;
  const { id } = await call('post', '/locations', {
    businessId: locations[0].businessId,
    name,
    timezone: 'America/New_York',
  });
  const items: E2eItems = await e2eMenu(request, API, owner, id);
  const tables: Record<string, string> = {};
  for (const [i, t] of ['4', 'Bar 2', '7', '9'].entries())
    tables[t] = (
      await call('post', `/locations/${id}/tables`, {
        name: t,
        area: 'Main',
        seats: 4,
        posX: 15 + 20 * i,
        posY: 30,
      })
    ).id;
  const waiter = `Wes Kitchen ${run}`;
  const { membershipId } = await call('post', '/staff', {
    displayName: waiter,
    roleKey: 'staff',
    locationId: id,
    pin: PIN,
  });
  const device = async (kind: 'terminal' | 'kds') => {
    const { code } = await call('post', '/devices/pairing-codes', {
      locationId: id,
      name: `E2E ${kind}`,
      kind,
    });
    return (await call('post', '/devices/pair', { code })).deviceToken as string;
  };
  const till = { 'x-device-token': await device('terminal') };
  const screen = { 'x-device-token': await device('kds') };
  /** A bill sent to the kitchen, on the cloud or on the venue's Relay. */
  const bill = async (
    table: string | null,
    lines: { menuItemId: string; quantity?: number; note?: string }[],
    base = API,
  ): Promise<Sent> => {
    const { accessToken } = await call(
      'post',
      `${base}/auth/pin-login`,
      { membershipId, pin: PIN },
      till,
    );
    const wes = { ...till, authorization: `Bearer ${accessToken}` };
    let o = await call(
      'post',
      `${base}/orders`,
      table
        ? { locationId: id, type: 'dine_in', tableId: tables[table], covers: 2 }
        : { locationId: id, type: 'takeaway' },
      wes,
    );
    for (const line of lines) o = await call('post', `${base}/orders/${o.id}/lines`, line, wes);
    return (await call('post', `${base}/orders/${o.id}/send`, { version: o.version }, wes)).order;
  };
  const ticketOf = (o: Sent, item: { name: string }) =>
    o.lines.find((l) => l.name === item.name)!.ticketId;

  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Location' }).click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
    page.getByRole('option', { name, exact: true }).click(),
  ]);
  await expect(page.getByRole('combobox', { name: 'Location' })).toContainText(name);
  return { id, name, started, owner, items, waiter, screen, till, call, bill, ticketOf };
}

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const card = (page: Page, o: Sent) =>
  page.getByRole('listitem', { name: `Ticket #${o.orderNumber}`, exact: true });

test('without a Relay: every button of the three pages, which follow the kitchen by themselves', async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const v = await venueOf(request, page, 'Kitchen');
  const { items, call } = v;
  const wes = `Wes ${v.waiter.split(' ').at(-1)![0]!.toUpperCase()}.`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const a = await v.bill('4', [
      { menuItemId: items.lasagne.id, quantity: 2, note: 'Nut allergy' },
      { menuItemId: items.bruschetta.id },
    ]);
    const b = await v.bill(null, [{ menuItemId: items.tiramisu.id }]);

    // ── Kitchen orders ──────────────────────────────────────────────────────
    await openPage(page, 'Kitchen', 'Kitchen orders');
    await expect(page).toHaveURL(/\/kitchen\/orders$/);
    const [fresh, making, ready] = [
      column(page, 'New orders'),
      column(page, 'Preparing'),
      column(page, 'Ready to serve'),
    ];
    await expect(fresh.getByRole('listitem', { name: /^Ticket/ })).toHaveCount(2);
    await expect(card(page, a)).toContainText(`Dine-in · Table 4 · ${wes}`);
    await expect(card(page, a)).toContainText('Nut allergy');
    await expect(card(page, b)).toContainText(`Takeaway · ${wes}`);
    await expect(making.getByText('Nothing is being made')).toBeVisible();
    await shot(page, 'kitchen-orders');
    await card(page, a).getByRole('button', { name: 'Start cooking' }).click();
    await expect(making.getByRole('listitem', { name: `Ticket #${a.orderNumber}` })).toBeVisible();
    await card(page, a).getByRole('button', { name: 'Mark ready' }).click();
    await expect(ready.getByRole('listitem', { name: `Ticket #${a.orderNumber}` })).toContainText(
      'Ready <1 min',
    );
    await card(page, a).getByRole('button', { name: 'Mark served' }).click();
    await expect(card(page, a)).toHaveCount(0);
    const served = (await call('get', `/orders/${a.id}`)) as Sent;
    expect(served.version).toBe(a.version);
    const { user } = await call('get', '/me');
    expect(served.lines.map((l) => l.kitchen!.servedByName)).toEqual([
      user.displayName,
      user.displayName,
    ]);

    // A bill sent meanwhile shows up by itself, and so does what the kitchen's own screen does.
    const c = await v.bill('Bar 2', [
      { menuItemId: items.espresso.id, quantity: 2 },
      { menuItemId: items.lasagne.id },
    ]);
    await expect(card(page, c)).toHaveCount(2, { timeout: 15_000 });
    await expect(card(page, c).first()).toContainText('Dine-in · Bar 2');
    await call('post', `/kds/tickets/${v.ticketOf(b, items.tiramisu)}/bump`, {}, v.screen);
    await expect(ready.getByRole('listitem', { name: `Ticket #${b.orderNumber}` })).toBeVisible({
      timeout: 15_000,
    });

    // One station at a time; the address keeps it.
    const stations = page.getByRole('group', { name: 'Stations' });
    await stations.getByRole('button', { name: /^Bar\s*1$/ }).click();
    await expect(page).toHaveURL(/station=/);
    await expect(page.getByRole('listitem', { name: /^Ticket/ })).toHaveCount(1);
    await expect(card(page, c)).toContainText('E2E Espresso');
    await page.reload();
    await expect(page.getByRole('listitem', { name: /^Ticket/ })).toHaveCount(1);
    await stations.getByRole('button', { name: /^All stations\s*3$/ }).click();
    await expect(page.getByRole('listitem', { name: /^Ticket/ })).toHaveCount(3);

    // The server is out of reach: the page keeps what it has and says so, then goes on.
    await page.route('**/kitchen/board?*', (r) => r.abort());
    await expect(page.getByText(/it is not up to date/)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('listitem', { name: /^Ticket/ })).toHaveCount(3);
    await page.unroute('**/kitchen/board?*');
    await expect(page.getByText(/it is not up to date/)).toHaveCount(0, { timeout: 15_000 });

    // ── Kitchen display ─────────────────────────────────────────────────────
    await page.getByRole('link', { name: 'Open kitchen display' }).click();
    await expect(page).toHaveURL(/\/kitchen\/display$/);
    await expect(page.getByText('2 active tickets')).toBeVisible();
    await expect(page.getByText(/^\d+:\d\d:\d\d [AP]M$/)).toBeVisible();
    const bar = card(page, c).filter({ hasText: 'E2E Espresso' });
    await bar.getByRole('button', { name: 'Bump' }).click();
    await expect(bar).toHaveCount(0);
    await page.getByRole('button', { name: 'Recall last bumped' }).click();
    // It is back with its drinks still ready; there and on the kitchen's own screen it waits for the bump.
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('Ready');
    const { toBump } = await call('get', '/kds/board', undefined, v.screen);
    expect(toBump.map((t: { id: string }) => t.id)).toEqual([v.ticketOf(c, items.espresso)]);
    // The order's number opens the order beside the page.
    await bar.getByRole('link', { name: `#${c.orderNumber}` }).click();
    await expect(page.getByRole('dialog')).toContainText(`#${c.orderNumber}`);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await call(
      'post',
      `/kds/tickets/${v.ticketOf(c, items.lasagne)}/lines/${c.lines.find((l) => l.name === items.lasagne.name)!.id}/cant-make`,
      { id: randomUUID(), reason: 'No pasta left', soldOut: true },
      v.screen,
    );
    const stuck = card(page, c).filter({ hasText: items.lasagne.name });
    await expect(stuck).toContainText(`Can’t make · asked ${wes}`, { timeout: 15_000 });
    await expect(stuck.getByRole('button', { name: 'Waiting for the waiter' })).toBeDisabled();
    await shot(page, 'kitchen-display');

    // Full screen shows the tickets alone; they still work there.
    await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    const leave = page.getByRole('button', { name: 'Exit full screen' }).last();
    await expect(leave).toBeVisible();
    await expect(bar.getByRole('link')).toHaveCount(0);
    await bar.getByRole('button', { name: 'Bump' }).click();
    await expect(bar).toHaveCount(0);
    await page.getByRole('button', { name: 'Recall last bumped' }).click();
    await expect(bar).toBeVisible();
    await leave.click();
    await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();
    // The kitchen's own undo: the drinks are to be made again.
    await call(
      'post',
      `/kds/tickets/${v.ticketOf(c, items.espresso)}/lines/${c.lines.find((l) => l.name === items.espresso.name)!.id}/state`,
      { from: 'ready', to: 'sent' },
      v.screen,
    );

    // ── Kitchen stations ────────────────────────────────────────────────────
    await backdateTicket(v.ticketOf(c, items.espresso), 16, v.started);
    await openPage(page, 'Kitchen', 'Kitchen stations');
    await expect(page).toHaveURL(/\/kitchen$/);
    const main = page.getByRole('main');
    const barCard = main
      .getByRole('region', { name: 'Stations' })
      .getByRole('listitem', { name: 'Bar', exact: true });
    await expect(barCard).toContainText('1 urgent', { timeout: 15_000 });
    const attention = column(page, 'Needs attention');
    await expect(attention).toContainText(`#${c.orderNumber} · Bar 2 is 16 min old`);
    await expect(attention).toContainText(
      `Can’t make 1× E2E Lasagne for #${c.orderNumber} · Bar 2`,
    );
    await expect(attention).toContainText(`No pasta left · waiting for ${wes} to answer`);
    await shot(page, 'kitchen-stations');
    await attention.getByRole('link', { name: 'Open order' }).first().click();
    await expect(page.getByRole('dialog')).toContainText(`#${c.orderNumber}`);
    await page.keyboard.press('Escape');
    const soldOut = column(page, 'Sold out');
    await expect(soldOut).toContainText('E2E Lasagne');
    await soldOut.getByRole('button', { name: 'E2E Lasagne back on' }).click();
    await expect(soldOut).not.toContainText('E2E Lasagne');
    const { items: offered } = await call('get', `/locations/${v.id}/item-availability`);
    expect(offered.find((i: { id: string }) => i.id === items.lasagne.id).isAvailable).toBe(true);
    await barCard.getByRole('link', { name: 'Open station' }).click();
    await expect(page).toHaveURL(/\/kitchen\/orders\?station=/);
    await expect(page.getByRole('listitem', { name: /^Ticket/ })).toHaveCount(1);

    // Nothing sticks out on a phone or a small screen, also with the design's five stations. The page scrolls in <main>.
    const more = ['Pizza oven', 'Cold', 'Wood fire and charcoal grill'];
    await page.route('**/kitchen/board?*', async (route) => {
      const answer = (await (await route.fetch()).json()) as HqKitchenBoard;
      answer.stations.push(...more.map((n, i) => ({ id: `${i}`.padStart(36, '0'), name: n })));
      for (const t of [...answer.tickets, ...answer.readyTickets])
        for (const l of t.lines) l.note = 'Nocoriander'.repeat(12);
      await route.fulfill({ json: answer });
    });
    for (const at of ['/kitchen/orders', '/kitchen/display', '/kitchen']) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(at);
      // It is there from the page's next reading on, five seconds later.
      await expect(page.getByText(more[2]!).first()).toBeAttached({ timeout: 15_000 });
      for (const width of [390, 768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await expect
          .poll(() => page.locator('main').evaluate((m) => m.scrollWidth - m.clientWidth))
          .toBeLessThanOrEqual(0);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await purgeLocations([v.id]);
  }
});

test('with a Relay: HQ asks it, and the same buttons work', async ({ page, request }) => {
  test.setTimeout(240_000);
  const v = await venueOf(request, page, 'Relay kitchen');
  const { items, call } = v;
  const data = mkdtempSync(path.join(tmpdir(), 'tably-kitchen-e2e-'));
  const output: string[] = [];
  const nowhere = path.join(data, 'none');
  const relay: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '../../relay'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      RELAY_PORT: String(RELAY_PORT),
      RELAY_HOST: '127.0.0.1',
      RELAY_DB_PATH: path.join(data, 'relay.sqlite'),
      RELAY_API_URL: `http://127.0.0.1:${API_PORT}`,
      RELAY_TERMINAL_DIST: nowhere,
      RELAY_KDS_DIST: nowhere,
      RELAY_CONSOLE_DIST: nowhere,
      RELAY_SYNC_INTERVAL_MS: '1000',
      RELAY_PAIRING_POLL_MS: '500',
      RELAY_LAN_ADDRESS: '127.0.0.1',
      LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  relay.stdout?.on('data', (d: Buffer) => output.push(String(d)));
  relay.stderr?.on('data', (d: Buffer) => output.push(String(d)));
  const stop = async () => {
    if (relay.exitCode !== null || relay.signalCode !== null) return;
    const gone = new Promise((done) => relay.once('exit', done));
    relay.kill();
    await gone;
  };
  try {
    let code = '';
    const status = async () =>
      (await fetch(`${RELAY}/relay/status`).then(
        (r) => r.json(),
        () => null,
      )) as { pairing: { status: string; code?: string }; hqData?: { tables: number } } | null;
    await expect
      .poll(
        async () => {
          const now = await status();
          return (code = now?.pairing.status === 'unpaired' ? (now.pairing.code ?? '') : '');
        },
        { message: `the Relay did not start:\n${output.join('')}`, timeout: 60_000 },
      )
      .not.toBe('');
    await call('post', `/locations/${v.id}/relays`, { code });
    await expect
      .poll(async () => (await status())?.hqData?.tables ?? 0, { timeout: 60_000 })
      .toBeGreaterThan(0);

    const a = await v.bill(
      '4',
      [{ menuItemId: items.lasagne.id, quantity: 2 }, { menuItemId: items.bruschetta.id }],
      `${RELAY}/api/v1`,
    );
    const screen = async () =>
      (await call('get', `${RELAY}/api/v1/kds/board`, undefined, v.screen)).tickets as {
        orderNumber: number;
        lines: { kitchen: { preparingAt: string | null } }[];
      }[];

    await page.goto('/kitchen/orders');
    await expect(card(page, a)).toBeVisible({ timeout: 20_000 });
    await card(page, a).getByRole('button', { name: 'Start cooking' }).click();
    const making = column(page, 'Preparing').getByRole('listitem', {
      name: `Ticket #${a.orderNumber}`,
    });
    await expect(making).toBeVisible({ timeout: 20_000 });
    // The kitchen's own screen at the venue has it too.
    expect((await screen())[0]!.lines.map((l) => l.kitchen.preparingAt !== null)).toEqual([
      true,
      true,
    ]);

    await page.goto('/kitchen/display');
    await card(page, a).getByRole('button', { name: 'Bump' }).click();
    await expect(card(page, a)).toHaveCount(0, { timeout: 20_000 });
    expect(await screen()).toEqual([]);
    await page.getByRole('button', { name: 'Recall last bumped' }).click();
    await expect(card(page, a)).toBeVisible({ timeout: 20_000 });
    await card(page, a).getByRole('button', { name: 'Bump' }).click();
    await expect(card(page, a)).toHaveCount(0, { timeout: 20_000 });
    // Nothing is left to bring back once it is served: HQ says so.
    await page.getByRole('link', { name: 'Board view' }).click();
    await card(page, a).getByRole('button', { name: 'Mark served' }).click();
    await expect(card(page, a)).toHaveCount(0, { timeout: 20_000 });
    await page.goto('/kitchen/display');
    await page.getByRole('button', { name: 'Recall last bumped' }).click();
    await expect(page.getByText('No bumped ticket to bring back')).toBeVisible({ timeout: 20_000 });

    // The Relay is gone: the pages show what it sent last, and nothing can be tapped.
    const b = await v.bill('7', [{ menuItemId: items.tiramisu.id }], `${RELAY}/api/v1`);
    await expect(card(page, b)).toBeVisible({ timeout: 20_000 });
    await stop();
    await backdateRelay(v.id, 3, v.started);
    await expect(page.getByText(/The Relay at .* cannot be reached/)).toBeVisible({
      timeout: 20_000,
    });
    await expect(card(page, b).getByRole('button', { name: 'Bump' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Recall last bumped' })).toBeDisabled();
  } finally {
    await stop();
    await purgeLocations([v.id]);
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
