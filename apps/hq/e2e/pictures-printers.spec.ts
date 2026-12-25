import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { e2eMenu, E2E_CATEGORY } from './menu';
import { purgeLocations } from './purge';

// HQ's order panel, Settings > Receipts, Devices > Printers (with a real Relay and a stand-in network printer) and menu
// photos, at a location of the test's own that is removed again with its books.

const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const API = `${process.env.API_URL ?? `http://localhost:${API_PORT}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const STOREFRONT = `http://localhost:${process.env.E2E_STOREFRONT_PORT ?? 4174}`;
const RELAY_PORT = Number(process.env.E2E_RELAY_PORT ?? 4110);
const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures for docs/design/08 sidebar: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function venue(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (method: 'get' | 'post' | 'put' | 'delete', url: string, data?: object) => {
    const r = await request[method](`${API}${url}`, { headers, ...(data ? { data } : {}) });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.status() === 204 ? null : r.json();
  };
  const { locations } = await call('get', '/locations');
  const name = `E2E Panel ${Date.now().toString(36)}`;
  const { id } = await call('post', '/locations', {
    businessId: locations[0].businessId,
    name,
    timezone: 'America/New_York',
  });
  const items = await e2eMenu(request, API, headers, id);
  return { id: id as string, name, headers, call, items };
}

/** Signed in, with the test's own location selected. */
async function signIn(page: Page, locationId: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  // What the location switcher leaves behind (React Router's cookie: base64 of the JSON).
  await page.context().addCookies([
    {
      name: 'tably_location',
      value: encodeURIComponent(Buffer.from(JSON.stringify(locationId)).toString('base64')),
      url: new URL(page.url()).origin,
    },
  ]);
}

/** A picture drawn by the browser: what a person would upload, without a file in the repository. */
async function drawn(page: Page, html: string, width: number, height: number) {
  const tab = await page.context().newPage();
  await tab.setViewportSize({ width, height });
  await tab.setContent(`<body style="margin:0">${html}</body>`);
  const buffer = await tab.screenshot({ type: 'png' });
  await tab.close();
  return buffer;
}

/** The picture has really loaded, not only its place on the page. */
const loaded = (page: Page, selector: string) =>
  expect
    .poll(() =>
      page
        .locator(selector)
        .first()
        .evaluate((img) => (img as HTMLImageElement).naturalWidth)
        .catch(() => 0),
    )
    .toBeGreaterThan(0);

test('the order panel: timeline, items, payments, refund, staff and books, over the page it opens on', async ({
  page,
  request,
}) => {
  const v = await venue(request);
  try {
    await v.call('post', `/locations/${v.id}/shifts`, { openingFloatMinor: 10_000 });
    const table = await v.call('post', `/locations/${v.id}/tables`, {
      name: '12',
      area: 'Main',
      seats: 4,
      posX: 30,
      posY: 30,
    });
    let order = await v.call('post', '/orders', {
      locationId: v.id,
      type: 'dine_in',
      tableId: table.id,
      covers: 4,
    });
    for (const [item, quantity, course] of [
      ['bruschetta', 2, 1],
      ['lasagne', 2, 2],
      ['espresso', 1, 2],
    ] as const)
      order = await v.call('post', `/orders/${order.id}/lines`, {
        menuItemId: v.items[item].id,
        quantity,
        course,
      });
    order = (await v.call('post', `/orders/${order.id}/send`, { version: order.version })).order;
    const line = (name: string) =>
      order.lines.find((l: { name: string }) => l.name === name) as { id: string };
    order = await v.call('post', `/orders/${order.id}/lines/${line('E2E Espresso').id}/void`, {
      version: order.version,
      reason: 'Spilled',
    });
    order = await v.call('post', `/orders/${order.id}/comps`, {
      version: order.version,
      reason: 'Long wait',
      lines: [{ lineId: line('E2E Bruschetta').id, quantity: 1 }],
    });

    // Still open: what is owed, and nothing in the books.
    await signIn(page, v.id);
    await page.goto(`/reports/payments?order=${order.id}`);
    const panel = page.getByRole('dialog');
    await expect(panel).toContainText(`Order #${order.orderNumber}`);
    await expect(panel).toContainText(`${v.name} · Table 12 · 4 covers`);
    await expect(panel).toContainText('Open');
    await expect(panel).toContainText('Balance due$51.17'); // $47.00 and its tax
    await expect(panel.getByRole('tabpanel')).toContainText('Order opened');
    await expect(panel.getByRole('tabpanel')).toContainText('Spilled');
    await expect(panel.getByRole('tabpanel')).toContainText('Awaiting payment');
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot(page, 'order-panel');

    await v.call('post', `/orders/${order.id}/payments`, {
      method: 'card',
      amountMinor: order.totalMinor,
      tipMinor: 900,
      reference: 'A1B2C3',
    });
    await v.call('post', `/orders/${order.id}/refunds`, {
      method: 'card',
      reason: 'Cold food',
      lines: [{ lineId: line('E2E Lasagne').id, quantity: 1 }],
    });

    // From the payments list, as a person would.
    await page.goto('/reports/payments');
    await page
      .getByRole('main')
      .getByRole('row')
      .filter({ hasText: v.name })
      .getByRole('link', { name: `#${order.orderNumber}` })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`order=${order.id}`));
    await expect(panel).toContainText('Part refunded');
    await panel.getByRole('tab', { name: 'Items' }).click();
    await expect(panel).toContainText('1 free: Long wait');
    await expect(panel).toContainText('1 refunded');
    await expect(panel).toContainText('DiscountsNone');
    await shot(page, 'order-panel-items');
    await panel.getByRole('tab', { name: 'Payments' }).click();
    await expect(panel).toContainText('code A1B2C3');
    await expect(panel).toContainText('$9.00 tip');
    await expect(panel.getByRole('region', { name: 'Refunds' })).toContainText('Cold food');
    await shot(page, 'order-panel-payments');
    await panel.getByRole('tab', { name: 'Audit' }).click();
    await expect(panel.getByRole('region', { name: 'Staff' })).toContainText('Gave items free');
    await expect(panel.getByRole('region', { name: 'Books' })).toContainText(/JE-\d{6}/);
    await shot(page, 'order-panel-audit');
    // Closing leaves the page as it was.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page).not.toHaveURL(/order=/);
    // Another organisation's, or a made-up, order says so and shows nothing.
    await page.goto('/reports/payments?order=01890000-0000-7000-8000-000000000000');
    await expect(panel.getByRole('alert')).toBeVisible();
  } finally {
    await purgeLocations([v.id]);
  }
});

test('a menu photo: uploaded in HQ, shown there, on the terminal and on the online menu', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const v = await venue(request);
  const item = v.items.lasagne;
  const slug = `e2e-photo-${Date.now().toString(36)}`;
  try {
    const week = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      opensMinute: 0,
      closesMinute: 1440,
    }));
    await v.call('put', `/locations/${v.id}/storefront`, { slug, displayName: 'E2E Photos' });
    await v.call('put', `/locations/${v.id}/storefront/hours`, { weekly: week, closedDays: [] });
    await v.call('post', `/locations/${v.id}/storefront/publish`, { published: true });

    await signIn(page, v.id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/menu');
    await page
      .getByRole('navigation', { name: 'Categories' })
      .getByRole('button', { name: new RegExp(`^${E2E_CATEGORY}`) })
      .click();
    await page.getByRole('button', { name: new RegExp(item.name) }).click();
    const editor = page.getByRole('region', { name: `Edit ${item.name}` });
    // Not a picture, whatever it is called.
    await editor.getByLabel('Photo', { exact: true }).setInputFiles({
      name: 'menu.png',
      mimeType: 'image/png',
      buffer: Buffer.from('<svg onload="alert(1)"/>'),
    });
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert').first()).toContainText(/picture|photo/i);

    await page.goto('/menu');
    await page
      .getByRole('navigation', { name: 'Categories' })
      .getByRole('button', { name: new RegExp(`^${E2E_CATEGORY}`) })
      .click();
    await page.getByRole('button', { name: new RegExp(item.name) }).click();
    const plate = await drawn(
      page,
      `<div style="width:1600px;height:1200px;background:linear-gradient(135deg,#6b4f3a,#c9a27a);display:grid;place-items:center">
         <div style="width:900px;height:900px;border-radius:50%;background:#fbf7f0;display:grid;place-items:center">
           <div style="width:560px;height:420px;border-radius:40px;background:repeating-linear-gradient(0deg,#d9482b 0 50px,#f4d58d 50px 90px,#8a2f1d 90px 120px)"></div></div></div>`,
      1600,
      1200,
    );
    await editor
      .getByLabel('Photo', { exact: true })
      .setInputFiles({ name: 'lasagne.png', mimeType: 'image/png', buffer: plate });
    await expect(editor.getByRole('img', { name: "The item's photo" })).toBeVisible();
    await shot(page, 'menu-photo-edit');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();
    await loaded(page, 'main img[src^="/photos/"]');
    await shot(page, 'menu-photo');

    // The terminal keeps it on the tablet (a blob of its own), not as an address to fetch each time.
    const tablet = await page.context().newPage();
    await tablet.setViewportSize({ width: 1180, height: 820 });
    await tablet.goto(TERMINAL);
    await tablet.getByRole('button', { name: /Marco Rossi/ }).click();
    await tablet.getByRole('group', { name: 'Enter your PIN' }).focus();
    await tablet.keyboard.type('1234');
    await tablet.keyboard.press('Enter');
    await tablet.getByRole('button', { name: 'Takeaway', exact: true }).click();
    await tablet.getByRole('button', { name: 'Start order' }).click();
    await tablet.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    const tile = `button:has-text("${item.name}") img[src^="blob:"]`;
    await loaded(tablet, tile);
    await shot(tablet, 'terminal-photos');
    // The line is gone, so is the card's reach for the server: the photo stays.
    await tablet.route('**/api/v1/photos/**', (r) => r.abort());
    await tablet.getByRole('button', { name: 'Floor' }).click();
    await tablet.getByRole('button', { name: 'Takeaway', exact: true }).click();
    await tablet.getByRole('button', { name: 'Start order' }).click();
    await tablet.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    await loaded(tablet, tile);
    await tablet.close();

    // The guest's menu, small in the list and large in the item.
    const guest = await page.context().newPage();
    const blocked: string[] = [];
    guest.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) blocked.push(m.text());
    });
    await guest.goto(`${STOREFRONT}/${slug}`);
    const card = guest.getByTestId('menu-item').filter({ hasText: item.name });
    await card.scrollIntoViewIfNeeded();
    await loaded(guest, `[data-testid="menu-item"] img[src^="/${slug}/photos/"]`);
    await shot(guest, 'storefront-photos');
    await card.getByRole('button').click();
    await loaded(guest, '[role="dialog"] img');
    await shot(guest, 'storefront-photo-item');
    expect(blocked).toEqual([]);
    await guest.close();

    // Taken off again.
    await page.getByRole('button', { name: new RegExp(item.name) }).click();
    await editor.getByRole('button', { name: 'Remove photo' }).click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();
    await expect(page.locator('main img[src^="/photos/"]')).toHaveCount(0);
  } finally {
    await request.delete(`${API}/menu-items/${item.id}/photo`, { headers: v.headers });
    // The two takeaways never had an item: cancelled, like staff would.
    const { locationId } = await (
      await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
    ).json();
    const floor = await v.call('get', `/locations/${locationId}/floor`);
    for (const o of floor.takeaways.filter((t: { lines: unknown[] }) => t.lines.length === 0))
      await v.call('post', `/orders/${o.id}/cancel`, { version: o.version });
    await purgeLocations([v.id]);
  }
});

test('receipts and printers: a logo and footer in HQ, a test page through the Relay, and the Relay away', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const v = await venue(request);
  const before = await v.call('get', `/locations/${v.id}/receipt-settings`);
  // The printer: it keeps what it is sent and answers status questions with "all well".
  const paper: Buffer[] = [];
  const printer = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (d) => {
      paper.push(d as Buffer);
      if ((d as Buffer).includes(Buffer.from([0x10, 0x04]))) socket.write(Buffer.from([0x12]));
    });
  });
  await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
  const port = (printer.address() as AddressInfo).port;
  const data = mkdtempSync(path.join(tmpdir(), 'tably-printer-e2e-'));
  let relay: ChildProcess | null = null;
  try {
    await signIn(page, v.id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/settings/receipts');
    const preview = page.getByRole('region', { name: 'Preview' });
    await page.getByLabel('Street').fill('12 Harbor Street');
    await page.getByLabel('City and state').fill('Brooklyn, NY');
    await page.getByLabel('ZIP code').fill('11201');
    await page.getByLabel('Tax number (EIN)').fill('12-3456789');
    await page.getByLabel('Show the tax number').check();
    await page.getByLabel('Footer').fill('Thank you, see you soon!\nnonnas.example');
    // The preview follows what is typed.
    await expect(preview).toContainText(v.name);
    await expect(preview).toContainText('12 Harbor Street');
    await expect(preview).toContainText('12-3456789');
    await expect(preview).toContainText('nonnas.example');
    await page.getByRole('button', { name: 'Save receipt' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    const logo = await drawn(
      page,
      `<div style="width:480px;height:200px;display:grid;place-items:center;font:700 72px Georgia,serif;border:12px double #111;box-sizing:border-box">Nonna's</div>`,
      480,
      200,
    );
    await page
      .getByLabel('Logo', { exact: true })
      .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: logo });
    await expect(page.getByRole('button', { name: 'Remove logo' })).toBeVisible();
    await loaded(page, 'section[aria-label="Preview"] img');
    await shot(page, 'receipts');
    await page.reload();
    await expect(page.getByLabel('Footer')).toHaveValue(/nonnas\.example/);

    // No Relay, no printers: said, with the way to pair one.
    await page.goto('/devices/printers');
    const place = page.getByRole('region', { name: v.name });
    await expect(place.getByRole('link', { name: 'Pair a Relay' })).toBeVisible();

    relay = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: path.resolve(import.meta.dirname, '../../relay'),
      env: {
        ...process.env,
        NODE_ENV: 'development',
        RELAY_PORT: String(RELAY_PORT),
        RELAY_HOST: '127.0.0.1',
        RELAY_DB_PATH: path.join(data, 'relay.sqlite'),
        RELAY_API_URL: `http://127.0.0.1:${API_PORT}`,
        RELAY_SYNC_INTERVAL_MS: '1000',
        RELAY_PAIRING_POLL_MS: '500',
        RELAY_LAN_ADDRESS: '127.0.0.1',
        LOG_LEVEL: 'warn',
      },
      stdio: 'ignore',
    });
    let code = '';
    await expect
      .poll(
        async () => {
          const res = await fetch(`${RELAY}/relay/status`).catch(() => null);
          const status = res?.ok ? await res.json() : null;
          code = status?.pairing.status === 'unpaired' ? (status.pairing.code ?? '') : '';
          return code;
        },
        { timeout: 60_000 },
      )
      .not.toBe('');
    await v.call('post', `/locations/${v.id}/relays`, { code, replace: true });

    const add = place.getByRole('button', { name: `Add a printer at ${v.name}` });
    await expect
      .poll(async () => (await page.reload(), await add.count()), { timeout: 60_000 })
      .toBe(1);
    await add.click();
    const form = page.getByRole('dialog', { name: 'Add a printer' });
    await form.getByLabel('Name').fill('Front counter');
    await form.getByLabel('Address').fill('127.0.0.1');
    await form.getByLabel('Port').fill(String(port));
    await form.getByLabel('Receipts').check();
    await form.getByLabel('Kitchen tickets: Bar').check();
    await shot(page, 'printer-add');
    await form.getByRole('button', { name: 'Add printer' }).click();
    await expect(form).toBeHidden();
    const row = place.getByRole('row').filter({ hasText: 'Front counter' });
    await expect(row.getByRole('button', { name: 'Test print on Front counter' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(row).toContainText('Receipts');
    await expect(row).toContainText('Bar');
    await row.getByRole('button', { name: 'Test print on Front counter' }).click();
    await expect(row).toContainText('Test page printed', { timeout: 30_000 });
    expect(Buffer.concat(paper).toString('latin1')).toContain('Front counter');
    await shot(page, 'printers');

    // Another printer is added and taken off again.
    await add.click();
    await form.getByLabel('Name').fill('Old printer');
    await form.getByLabel('Address').fill('127.0.0.1');
    await form.getByLabel('Port').fill(String(port));
    await form.getByRole('button', { name: 'Add printer' }).click();
    const old = place.getByRole('button', { name: 'Remove Old printer' });
    await expect(old).toBeVisible({ timeout: 30_000 });
    page.once('dialog', (d) => void d.accept());
    await old.click();
    await expect(old).toBeHidden({ timeout: 30_000 });

    // The Relay is away: the page says so, and a change waits for it.
    const stopped = new Promise((r) => relay!.once('exit', r));
    relay.kill();
    await stopped;
    relay = null;
    await page.goto('/devices');
    await expect(page.getByRole('main')).toContainText('Front counter');
    await shot(page, 'devices-printers');
  } finally {
    relay?.kill();
    await new Promise((r) => printer.close(r));
    await v.call('put', `/locations/${v.id}/receipt-settings`, {
      footer: before.footer,
      showAddress: before.showAddress,
      showTaxNumber: before.showTaxNumber,
      taxNumber: before.taxNumber,
      addressLine1: null,
      city: null,
      postcode: null,
    });
    await request.delete(`${API}/locations/${v.id}/receipt-logo`, { headers: v.headers });
    await purgeLocations([v.id]);
    await new Promise((r) => setTimeout(r, 500));
    rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  }
});
