import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';

// Kitchen and waiter: the till and the kitchen screen side by side, from sending an order to preparing, ready, the alert and
// served, then "Can't make this" with each answer, and the kitchen's start page. `relay-offline.spec.ts` retries a failed
// print on a Relay.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const KDS_APP = `http://localhost:${process.env.E2E_KDS_PORT ?? 5176}/kds/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
/** Both screens ask every five seconds. */
const SOON = { timeout: 15_000 };

/** Pictures for docs/design/13 phase 10: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
};

// A tablet held sideways.
test.use({ viewport: { width: 1194, height: 834 }, actionTimeout: 15_000 });

test('preparing, ready, the alert, served, "Can’t make this" and the start page', async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const read = async (url: string) =>
    (await request.get(`${API}${url}`, { headers: owner })).json();
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  const run = Date.now().toString(36).slice(-3);
  const area = `E2E kitchen ${run}`;
  const added = await request.post(`${API}/locations/${locationId}/tables`, {
    headers: owner,
    data: { name: `K${run}`, area, seats: 4, posX: 30, posY: 30 },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const table: { id: string; name: string } = await added.json();
  let orderId = '';
  const bill = () => read(`/orders/${orderId}`);

  try {
    // ── The kitchen's start page, before the order ──────────────────────────
    const kitchen = await page.context().newPage();
    await kitchen.goto(KDS_APP);
    await expect(kitchen.getByRole('heading', { name: 'Choose a station' })).toBeVisible();
    const card = (station: string) =>
      kitchen.getByRole('button', { name: new RegExp(`^${station}: \\d+ new`) });
    /** new, preparing, ready, urgent */
    const numbers = async (station: string) =>
      ((await card(station).getAttribute('aria-label')) ?? '').match(/\d+/g)!.map(Number);
    await expect(card('Kitchen')).toBeVisible();
    await expect(card('No station')).toBeVisible();
    const before = await numbers('Kitchen');

    // ── Marco opens a table and sends three dishes and a coffee ─────────────
    await page.addInitScript(() => {
      // The chime, counted instead of heard.
      AudioContext.prototype.resume = function () {
        const n = Number(document.body.getAttribute('data-chimes') ?? 0);
        document.body.setAttribute('data-chimes', String(n + 1));
        return Promise.resolve();
      };
    });
    const chimes = async () =>
      Number((await page.locator('body').getAttribute('data-chimes')) ?? 0);
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: area }).click();
    await page.getByRole('button', { name: `Table ${table.name}, free` }).click();
    await page.getByRole('button', { name: `Open table ${table.name}` }).click();
    await page.getByRole('button', { name: '2', exact: true }).click();
    const order = page.getByRole('complementary', { name: 'Order' });
    const menu = page.getByRole('region', { name: 'Menu' });
    const tile = (key: keyof typeof items) =>
      menu.getByRole('button', { name: new RegExp(`^${items[key].name}`) });
    await page.getByRole('searchbox', { name: 'Find an item' }).fill('e2e');
    for (const key of ['bruschetta', 'lasagne', 'tiramisu', 'espresso'] as const) {
      await tile(key).click();
      await expect(order.getByText(items[key].name)).toBeVisible();
    }
    await order.getByRole('button', { name: /^Send to kitchen/ }).click();
    await expect(order.getByRole('status')).toHaveText('Sent 4 items to the kitchen');
    const floor = await read(`/locations/${locationId}/floor`);
    orderId = floor.tables.find((t: { id: string }) => t.id === table.id).order.id;
    const sent = await bill();
    const line = (key: keyof typeof items) =>
      order.getByRole('listitem').filter({ hasText: items[key].name });
    await expect(line('bruschetta')).toContainText('Sent');

    // ── The start page counts it; its card opens the station's board ────────
    await expect.poll(async () => (await numbers('Kitchen'))[0], SOON).toBe(before[0]! + 1);
    await shot(kitchen, 'kds-start');
    await card('Kitchen').click();
    const ticket = kitchen.getByRole('article', { name: `Ticket ${table.name}` });
    const dish = (key: keyof typeof items) =>
      ticket.getByRole('listitem').filter({ hasText: items[key].name });
    const tap = (key: keyof typeof items) =>
      ticket.getByRole('button', { name: new RegExp(`^1× ${items[key].name}:`) }).click();
    await expect(dish('lasagne')).toBeVisible();
    await expect(ticket).not.toContainText(items.espresso.name); // the bar's

    // ── Preparing, a wrong tap undone, ready ────────────────────────────────
    const inLane = (name: string) =>
      kitchen
        .getByRole('region', { name, exact: true })
        .getByRole('article', { name: `Ticket ${table.name}` });
    /** The item's own button says how far it is. */
    const stands = (key: keyof typeof items, state: string) =>
      expect(
        ticket.getByRole('button', { name: new RegExp(`^1× ${items[key].name}: ${state}`) }),
      ).toBeVisible();
    await expect(inLane('Start cooking')).toBeVisible();
    await tap('bruschetta');
    // One item started: the ticket is being cooked, and what was not started says so.
    await expect(inLane('Cooking')).toBeVisible();
    await stands('bruschetta', 'Preparing');
    await expect(dish('lasagne')).toContainText('Sent');
    await expect(line('bruschetta')).toContainText('Preparing', SOON);
    await tap('lasagne');
    await stands('lasagne', 'Preparing');
    await ticket.getByRole('button', { name: `Undo preparing: ${items.lasagne.name}` }).click();
    await stands('lasagne', 'Sent');
    await tap('lasagne');
    await stands('lasagne', 'Preparing');
    const quietUntilNow = await chimes();
    await tap('bruschetta');
    await expect(dish('bruschetta')).toContainText('Ready');
    await shot(kitchen, 'kds-items');

    // ── The waiter hears it once, on every screen ───────────────────────────
    const ready = page.getByRole('alert', { name: 'Ready to serve' });
    await expect(ready).toContainText(`Table ${table.name} · 1× ${items.bruschetta.name}`, SOON);
    await expect(line('bruschetta')).toContainText('Ready', SOON);
    expect(await chimes()).toBe(quietUntilNow + 1);
    await shot(page, 'till-ready');
    await page.getByRole('button', { name: 'Floor' }).click();
    const seat = page.getByRole('button', { name: new RegExp(`^Table ${table.name}, open order`) });
    await expect(seat).toHaveAccessibleName(/1 ready to serve$/);
    await shot(page, 'till-ready-floor');
    // A tap on the alert opens the order. The bill is the one that was sent, to the last number.
    await ready.getByRole('button', { name: new RegExp(`^Table ${table.name}`) }).click();
    await expect(order.getByRole('heading', { name: `Table ${table.name}` })).toBeVisible();
    expect(await bill()).toMatchObject({ version: sent.version, totalMinor: sent.totalMinor });

    // ── Served, not after all, served ───────────────────────────────────────
    await order.getByRole('button', { name: `Served: ${items.bruschetta.name}` }).click();
    await expect(line('bruschetta')).toContainText('Served');
    await expect(ready).toBeHidden();
    await order
      .getByRole('button', { name: `Not served after all: ${items.bruschetta.name}` })
      .click();
    await expect(line('bruschetta')).toContainText('Ready');
    await order.getByRole('button', { name: `Served: ${items.bruschetta.name}` }).click();
    await expect(line('bruschetta')).toContainText('Served');
    // Ready at the moment it was before: nothing new to hear.
    expect(await chimes()).toBe(quietUntilNow + 1);

    // ── "Can't make this": sold out, and taken back ─────────────────────────
    const dialog = kitchen.getByRole('dialog', { name: 'Can’t make this' });
    const cantMake = async (key: keyof typeof items) => {
      await ticket.getByRole('button', { name: `Can’t make this: ${items[key].name}` }).click();
      await expect(dialog).toContainText(items[key].name);
    };
    await cantMake('tiramisu');
    await expect(dialog.getByRole('checkbox')).toBeChecked();
    await shot(kitchen, 'kds-cant-make');
    await dialog.getByRole('button', { name: 'Tell the waiter' }).click();
    await expect(dish('tiramisu')).toContainText('Can’t make: Sold out');
    const cant = page.getByRole('alert', { name: 'The kitchen can’t make something' });
    await expect(cant).toContainText(`1× ${items.tiramisu.name} (Sold out)`, SOON);
    const question = (key: keyof typeof items) =>
      order.getByRole('group', { name: `The kitchen can’t make ${items[key].name}` });
    await expect(question('tiramisu')).toContainText('Sold out', SOON);
    await expect(tile('tiramisu')).toHaveCount(0, { timeout: 25_000 }); // nobody orders another
    await shot(page, 'till-cant-make');
    await kitchen.getByRole('button', { name: `We can make it: ${items.tiramisu.name}` }).click();
    await expect(dish('tiramisu')).not.toContainText('Can’t make');
    await expect(question('tiramisu')).toBeHidden(SOON);
    await expect(cant).toBeHidden(SOON);

    // ── Asked again with a reason of its own: keep it, then take it off ─────
    const ask = async (reason: string) => {
      await cantMake('tiramisu');
      await dialog.getByRole('radio', { name: 'Another reason' }).click();
      await dialog.getByLabel('Say why').fill(reason);
      await expect(dialog.getByRole('checkbox')).not.toBeChecked();
      await dialog.getByRole('button', { name: 'Tell the waiter' }).click();
      await expect(question('tiramisu')).toContainText(reason, SOON);
    };
    await ask('Fridge is broken');
    await question('tiramisu')
      .getByRole('button', { name: /^Keep it/ })
      .click();
    await expect(question('tiramisu')).toBeHidden();
    await expect(dish('tiramisu')).toContainText('Marco Rossi: keep it, please make it', SOON);
    await ask('No, it is really broken');
    await question('tiramisu').getByRole('button', { name: 'Take it off the bill' }).click();
    // Marco needs no manager's PIN for it.
    await expect(order.getByRole('status')).toHaveText(`Took ${items.tiramisu.name} off the bill`);
    await expect(line('tiramisu')).toContainText(
      /Void: No, it is really broken · asked by the kitchen/,
    );
    await shot(page, 'till-taken-off');
    const after = await bill();
    const off = sent.lines.find((l: { name: string }) => l.name === items.tiramisu.name);
    expect(after.totalMinor).toBe(sent.totalMinor - off.grossMinor);
    expect(after.version).toBe(sent.version + 1);

    // ── The last open item is ready: the ticket is done ─────────────────────
    await expect(dish('tiramisu').getByText('(void)')).toBeAttached(SOON);
    await ticket.getByRole('button', { name: `Finish cooking: ${table.name}` }).click();
    // The waiter hears it now, not at the bump.
    await expect(inLane('Finish')).toBeVisible();
    await expect(ready).toContainText(items.lasagne.name, SOON);
    await ticket.getByRole('button', { name: `Bump ticket: ${table.name}` }).click();
    await expect(ticket).toHaveCount(0, SOON);
    await expect(ready).toContainText(items.lasagne.name);

    // ── Nobody comes for it: amber, then red until it is silenced ───────────
    // The server's clock runs ahead; everything else is what it says.
    let ahead = 6;
    await page.route('**/kitchen-alerts', async (route) => {
      const answer = await route.fetch();
      const body = await answer.json();
      body.now = new Date(Date.parse(body.now) + ahead * 60_000).toISOString();
      await route.fulfill({ response: answer, json: body });
    });
    await expect(ready).toContainText('6 min', SOON);
    await expect(ready.getByRole('button', { name: 'Silence' })).toHaveCount(0);
    await shot(page, 'till-ready-amber');
    ahead = 11;
    await expect(ready).toContainText('11 min', SOON);
    await shot(page, 'till-ready-red');
    const heard = await chimes();
    await expect.poll(chimes, { timeout: 40_000 }).toBeGreaterThan(heard);
    await ready.getByRole('button', { name: 'Silence' }).click();
    await expect(ready.getByRole('button', { name: 'Silence' })).toHaveCount(0);
    await expect(ready).toBeVisible(); // it still has to be served

    // ── The bar's coffee too: all of it from the list ───────────────────────
    await kitchen.getByRole('button', { name: 'Back to the start page' }).click();
    await expect.poll(async () => (await numbers('Kitchen'))[2], SOON).toBe(before[2]! + 1);
    await card('Bar').click();
    await ticket.getByRole('button', { name: `Start cooking: ${table.name}` }).click();
    await ticket.getByRole('button', { name: `Finish cooking: ${table.name}` }).click();
    await expect(inLane('Finish')).toBeVisible();
    await expect(order.getByText('2 ready to serve')).toBeVisible(SOON);
    await ready.getByRole('button', { name: /^See all/ }).click();
    const list = page.getByRole('region', { name: 'Ready to serve' });
    await expect(list).toContainText(items.espresso.name, SOON);
    await expect(ready).toHaveCount(0); // the list itself is on the screen
    await shot(page, 'till-kitchen-list');
    await list.getByRole('button', { name: 'All served' }).click();
    await expect(list).toContainText('Nothing waits for you.');
    // Served: nobody has to bump it.
    await expect(ticket).toHaveCount(0, SOON);
    const states = (await bill()).lines
      .filter((l: { status: string }) => l.status === 'sent')
      .map((l: { kitchen: { servedByName: string } }) => l.kitchen.servedByName);
    expect(states).toEqual(['Marco Rossi', 'Marco Rossi', 'Marco Rossi']);
    expect((await bill()).version).toBe(after.version);

    // ── The screen keeps its station ────────────────────────────────────────
    await kitchen.reload();
    await expect(
      kitchen.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: /^Bar/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await kitchen.close();

    // ── HQ: who asked for the void ──────────────────────────────────────────
    const hq = await page.context().newPage();
    await hq.setViewportSize({ width: 1440, height: 900 });
    await hq.goto('/login');
    await hq.getByLabel('Email').fill(OWNER.email);
    await hq.getByLabel('Password').fill(OWNER.password);
    await hq.getByRole('button', { name: 'Sign in' }).click();
    await expect(hq.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await hq.goto('/reports/operations/voids');
    const row = hq.getByRole('row').filter({ hasText: `#${sent.orderNumber}` });
    await expect(row).toContainText('No, it is really broken');
    await expect(row).toContainText('Marco Rossi');
    await expect(row).toContainText(/Asked by the kitchen \(.+\)/);
    await shot(hq, 'hq-voids-kitchen');
    await hq.goto(`/orders?order=${orderId}`);
    await expect(hq.getByRole('dialog')).toContainText(/Asked by the kitchen/);
    await hq.close();
  } finally {
    if (orderId) {
      const o = await bill();
      if (o.status === 'open') {
        for (const l of o.lines)
          await request.delete(`${API}/orders/${orderId}/lines/${l.id}?reason=e2e`, {
            headers: owner,
          });
        await request.post(`${API}/orders/${orderId}/cancel`, { headers: owner, data: {} });
      }
    }
    await request.put(`${API}/kds/items/${items.tiramisu.id}/availability`, {
      headers: KDS,
      data: { isAvailable: true },
    });
    await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
  }
});
