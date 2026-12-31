import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';

// Tables and waiters on the till: a table is moved, items go to a table of their own and are joined back, the bill is
// handed over and protected, a manager's PIN opens it, and the second print of the receipt says COPY. Then HQ has it all.
// `relay-offline.spec.ts` does a move on a Relay.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const KDS_APP = `http://localhost:${process.env.E2E_KDS_PORT ?? 5176}/kds/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures for docs/design/13 phase 10: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
};

// A tablet held sideways.
test.use({ viewport: { width: 1194, height: 834 }, actionTimeout: 15_000 });

test('move a table, move items, join, hand over, protect, and COPY', async ({ page, request }) => {
  test.setTimeout(180_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const send = async (url: string, data: object, method: 'post' | 'patch' = 'post') => {
    const res = await request[method](`${API}${url}`, { headers: owner, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const read = async (url: string) =>
    (await request.get(`${API}${url}`, { headers: owner })).json();
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  const run = Date.now().toString(36).slice(-3);
  const area = `E2E move ${run}`;
  const tables: { id: string; name: string }[] = [];
  const orders: string[] = [];
  const table = async (n: number, seats: number, posX: number, posY: number) => {
    const t = await send(`/locations/${locationId}/tables`, {
      name: `${run}${n}`,
      area,
      seats,
      posX,
      posY,
    });
    tables.push(t);
    return t as { id: string; name: string };
  };
  const tickets = async (id: string) =>
    (await (await request.get(`${API}/kds/board`, { headers: KDS })).json()).tickets.filter(
      (t: { orderId: string }) => t.orderId === id,
    ) as { id: string; tableName: string; serverName: string }[];
  const protect = (on: boolean) =>
    send(`/locations/${locationId}`, { protectWaiterBills: on }, 'patch');

  try {
    const one = await table(1, 4, 20, 20);
    const two = await table(2, 4, 50, 20);
    const three = await table(3, 2, 80, 20);
    await page.addInitScript(() => {
      window.print = () => {
        const n = Number(document.body.getAttribute('data-printed') ?? 0);
        document.body.setAttribute('data-printed', String(n + 1));
      };
    });
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: area }).click();
    await page.getByRole('button', { name: `Table ${one.name}, free` }).click();
    await page.getByRole('button', { name: `Open table ${one.name}` }).click();
    await page.getByRole('button', { name: '4', exact: true }).click();

    // ── An order: three lasagnes and a tiramisu, sent ───────────────────────
    const order = page.getByRole('complementary', { name: 'Order' });
    const search = page.getByRole('searchbox', { name: 'Find an item' });
    const pad = page.getByRole('group', { name: 'Quantity pad' });
    const tile = (key: keyof typeof items) =>
      page
        .getByRole('region', { name: 'Menu' })
        .getByRole('button', { name: new RegExp(`^${items[key].name}`) });
    await search.fill('e2e');
    await pad.getByRole('button', { name: '3', exact: true }).click();
    await tile('lasagne').click();
    await tile('tiramisu').click();
    await expect(order.getByText(items.tiramisu.name)).toBeVisible();
    await order.getByRole('button', { name: /^Send to kitchen/ }).click();
    await expect(order.getByRole('status')).toHaveText('Sent 2 items to the kitchen');
    const floor = await read(`/locations/${locationId}/floor`);
    const id: string = floor.tables.find((t: { id: string }) => t.id === one.id).order.id;
    orders.push(id);
    const start = await read(`/orders/${id}`);
    const sentBefore = (await tickets(id)).map((t) => t.id);

    // ── Move the table ──────────────────────────────────────────────────────
    const dialog = page.getByRole('dialog');
    const menu = order.getByRole('button', { name: 'Move or hand over' });
    await menu.click();
    await expect(dialog).toContainText(`Table ${one.name}, bill #${start.orderNumber}`);
    await expect(dialog.getByRole('button', { name: /^Hand over/ })).toBeEnabled();
    await shot(page, 'till-move-menu');
    await dialog.getByRole('button', { name: /^Move to another table/ }).click();
    await dialog.getByRole('button', { name: new RegExp(`^${two.name}`) }).click();
    await shot(page, 'till-move-table');
    await dialog.getByRole('button', { name: `Move to ${two.name}` }).click();
    await expect(page.getByRole('heading', { name: `Table ${two.name}` })).toBeVisible();
    await expect(order.getByRole('status')).toHaveText(`Moved to table ${two.name}`);
    // The kitchen has the same ticket, at the new table.
    expect(await tickets(id)).toMatchObject([{ id: sentBefore[0], tableName: two.name }]);

    // ── One lasagne goes to a free table, with one guest ────────────────────
    await menu.click();
    await dialog.getByRole('button', { name: /^Move some items/ }).click();
    const go = dialog.getByRole('button', { name: /^Move (items|\d+ items?)/ });
    await expect(go).toBeDisabled();
    await dialog.getByRole('button', { name: `More: ${items.lasagne.name}` }).click();
    await dialog
      .getByRole('group', { name: 'Free tables' })
      .getByRole('button', { name: new RegExp(`^${three.name}`) })
      .click();
    await expect(dialog.getByRole('group', { name: 'Guests who go along' })).toContainText('of 4');
    await shot(page, 'till-move-items');
    await dialog.getByRole('button', { name: `Move 1 item to ${three.name}` }).click();
    await expect(order.getByRole('status')).toContainText(`Moved 1 item to table ${three.name}`);
    await expect(
      order.getByRole('button', { name: new RegExp(`^2× ${items.lasagne.name}`) }),
    ).toBeVisible();
    const apart = (await read(`/locations/${locationId}/floor`)).tables.find(
      (t: { id: string }) => t.id === three.id,
    ).order;
    orders.push(apart.id);
    const left = await read(`/orders/${id}`);
    expect(left.subtotalMinor + (await read(`/orders/${apart.id}`)).subtotalMinor).toBe(
      start.subtotalMinor,
    );
    expect([left.covers, apart.covers]).toEqual([3, 1]);

    // ── And comes back: the new bill is joined into this one ────────────────
    await page.getByRole('button', { name: 'Floor' }).click();
    await page.getByRole('tab', { name: area }).click();
    await page.getByRole('button', { name: new RegExp(`^Table ${three.name}, `) }).click();
    await menu.click();
    await dialog.getByRole('button', { name: /^Join with another bill/ }).click();
    await dialog
      .getByRole('group', { name: 'Open bills' })
      .getByRole('button', { name: new RegExp(`^${two.name} · #${start.orderNumber}`) })
      .click();
    const dollars = (minor: number) => `$${(minor / 100).toFixed(2)}`;
    await expect(dialog.getByLabel('Joined total')).toHaveText(
      dollars(left.totalMinor + apart.totalMinor),
    );
    await expect(dialog).toContainText('This cannot be undone');
    await shot(page, 'till-join');
    await dialog.getByRole('button', { name: `Join into #${start.orderNumber}` }).click();
    await expect(page.getByRole('heading', { name: `Table ${two.name}` })).toBeVisible();
    const joined = await read(`/orders/${id}`);
    expect(joined).toMatchObject({ covers: 4, totalMinor: left.totalMinor + apart.totalMinor });
    expect(joined.lines.reduce((n: number, l: { quantity: number }) => n + l.quantity, 0)).toBe(4);

    // ── A bill being split stays as it is, until Back ───────────────────────
    await order.getByRole('button', { name: 'Split bill' }).click();
    await expect.poll(async () => (await read(`/orders/${id}`)).splitAt).not.toBeNull();
    await page.getByRole('button', { name: `Table ${two.name}`, exact: true }).click();
    await expect(page.getByRole('heading', { name: `Table ${two.name}` })).toBeVisible();
    expect((await read(`/orders/${id}`)).splitAt).toBeNull();

    // ── Handed over to Ana ──────────────────────────────────────────────────
    await menu.click();
    await dialog.getByRole('button', { name: /^Hand over/ }).click();
    await dialog.getByRole('button', { name: /^Ana Costa/ }).click();
    await shot(page, 'till-hand-over');
    await dialog.getByRole('button', { name: 'Hand over to Ana' }).click();
    await expect(order.getByRole('status')).toHaveText('This is Ana Costa’s bill now');
    await expect(order).toContainText(`#${start.orderNumber} · Ana C.`);
    const kitchen = await page.context().newPage();
    await kitchen.goto(KDS_APP);
    await kitchen.getByRole('button', { name: /^All stations: / }).click();
    await expect(kitchen.getByRole('article').filter({ hasText: two.name }).first()).toContainText(
      'Ana',
    );
    await shot(kitchen, 'kds-moved');
    await kitchen.close();

    // ── Protected in HQ: Marco may look, Ana's PIN opens it ─────────────────
    const hq = await page.context().newPage();
    await hq.setViewportSize({ width: 1440, height: 900 });
    await hq.goto('/login');
    await hq.getByLabel('Email').fill(OWNER.email);
    await hq.getByLabel('Password').fill(OWNER.password);
    await hq.getByRole('button', { name: 'Sign in' }).click();
    await expect(hq.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await hq.goto(`/locations/${locationId}/bills`);
    const setting = hq
      .getByRole('region', { name: 'Waiters’ bills' })
      .getByRole('group', { name: 'Protect other waiters’ bills' });
    await expect(setting.getByText('Off', { exact: true })).toBeVisible();
    await setting.getByRole('button', { name: 'Turn on' }).click();
    await expect(setting.getByText('On', { exact: true })).toBeVisible();
    await shot(hq, 'hq-protect');

    // The till hears of it with its next look at the menu.
    const lock = order.getByRole('note').filter({ hasText: 'Ana C.’s bill' });
    await expect(lock).toBeVisible({ timeout: 40_000 });
    await expect(menu).toBeDisabled();
    await expect(order.getByRole('button', { name: /^Pay / })).toBeDisabled();
    await expect(tile('lasagne')).toBeDisabled();
    await expect(order.getByRole('button', { name: 'Print bill' })).toBeEnabled();
    await shot(page, 'till-protected');
    await lock.getByRole('button', { name: 'Change bill' }).click();
    await dialog.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await shot(page, 'till-protected-pin');
    await dialog.getByRole('button', { name: 'Open the bill' }).click();
    await expect(lock).toBeHidden();
    await expect(order.getByRole('button', { name: /^Pay / })).toBeEnabled();

    // ── Paid by Marco; the first receipt is the receipt, the next is a copy ──
    await order.getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await page.getByRole('button', { name: 'Receipt' }).click();
    const receipt = page.getByRole('article', { name: 'Receipt' });
    const print = page.getByRole('button', { name: 'Print', exact: true });
    await expect(receipt).toContainText('Paid in full');
    await print.click();
    await expect(page.locator('body')).toHaveAttribute('data-printed', '1');
    await expect(receipt).not.toContainText('COPY');
    await print.click();
    await expect(page.locator('body')).toHaveAttribute('data-printed', '2');
    await expect(receipt).toContainText('COPY');
    await shot(page, 'receipt-copied');

    // ── HQ: who did what, and where the joined bill went ────────────────────
    await hq.goto(`/orders?order=${id}`);
    const panel = hq.getByRole('dialog');
    await expect(panel).toContainText('Marco Rossi · now Ana Costa’s bill');
    for (const text of [
      `Moved to table ${two.name}`,
      `Items moved to #${apart.orderNumber}`,
      `Bill #${apart.orderNumber} joined this one`,
      'Handed over to Ana Costa',
      'Opened with a manager’s PIN',
    ])
      await expect(panel.getByText(text)).toBeVisible();
    await shot(hq, 'hq-order-moves');
    await panel.getByRole('tab', { name: 'Audit' }).click();
    await expect(panel.getByRole('region', { name: 'Staff' })).toContainText('Took payment');
    await hq.goto(`/orders?order=${apart.id}`);
    await expect(panel.getByRole('note')).toContainText(`Joined into #${start.orderNumber}`);
    await expect(panel.getByText('Joined', { exact: true })).toBeVisible();
    await hq.close();
  } finally {
    await protect(false);
    for (const id of orders) {
      const o = await read(`/orders/${id}`);
      if (o.status !== 'open') continue;
      for (const l of o.lines)
        await request.delete(`${API}/orders/${id}/lines/${l.id}?reason=e2e`, { headers: owner });
      await request.post(`${API}/orders/${id}/cancel`, { headers: owner, data: {} });
    }
    for (const t of tables)
      await request.patch(`${API}/tables/${t.id}`, { headers: owner, data: { isActive: false } });
    for (const id of orders)
      for (const t of await tickets(id))
        await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
