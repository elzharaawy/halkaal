import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import path from 'node:path';
import { closeOpenDrawer } from './drawer';
import { e2eMenu } from './menu';

// The Order taking tab: an order kept on the tablet until it is placed, then all the way through the kitchen screen to the
// payment; and what the waiter sees when something changed before it was placed.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const KDS_APP = `http://localhost:${process.env.E2E_KDS_PORT ?? 5176}/kds/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
/** Every screen asks again after a few seconds; the menu after fifteen. */
const SOON = { timeout: 25_000 };

/** Pictures for docs/design/15 kitchen and terminal/built: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
};

/** Whatever a broken run left open: its items voided, then the order itself. */
const putAway = async (request: APIRequestContext, owner: Record<string, string>, id: string) => {
  const o = await (await request.get(`${API}/orders/${id}`, { headers: owner })).json();
  if (o.status !== 'open') return;
  for (const l of o.lines)
    await request.delete(`${API}/orders/${id}/lines/${l.id}?reason=e2e`, { headers: owner });
  await request.post(`${API}/orders/${id}/cancel`, { headers: owner, data: {} });
};

const signIn = async (page: Page, name: string, pin: string) => {
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByRole('group', { name: 'Enter your PIN' }).focus();
  await page.keyboard.type(pin);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Floor plan' })).toBeVisible();
};

test.use({ viewport: { width: 1440, height: 1024 }, actionTimeout: 15_000 });

test('an order from the Order taking tab: placed, cooked, bumped, recalled, served and paid', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const read = async (url: string) =>
    (await request.get(`${API}${url}`, { headers: owner })).json();
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  await closeOpenDrawer(request, API, owner, locationId);
  const run = Date.now().toString(36).slice(-3);
  const area = `E2E order ${run}`;
  const table: { id: string; name: string } = await (
    await request.post(`${API}/locations/${locationId}/tables`, {
      headers: owner,
      data: { name: `N${run}`, area, seats: 4, posX: 30, posY: 30 },
    })
  ).json();
  let orderId = '';
  const bill = () => read(`/orders/${orderId}`);

  try {
    await page.goto(TERMINAL);
    await signIn(page, 'Marco Rossi', '1234');
    await page.getByRole('tab', { name: 'Order taking' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Order taking' })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menu' });
    const draft = page.getByRole('complementary', { name: 'Current order' });
    const place = draft.getByRole('button', { name: 'Place order' });
    await expect(place).toBeDisabled();

    // ── Everything is under "All"; an item with options asks for them ───────
    await expect(menu.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
    await menu.getByRole('searchbox').fill('e2e');
    await menu.getByRole('button', { name: new RegExp(`^${items.bruschetta.name}`) }).click();
    await menu.getByRole('button', { name: new RegExp(`^${items.cacio.name}`) }).click();
    const options = page.getByRole('dialog', { name: items.cacio.name });
    await options.getByRole('button', { name: /^Large/ }).click();
    await options.getByRole('button', { name: /^Add to order/ }).click();
    const quantity = draft.getByRole('group', { name: `Quantity of ${items.bruschetta.name}` });
    await draft.getByRole('button', { name: `One more ${items.bruschetta.name}` }).click();
    await expect(quantity).toContainText('2');
    await expect(draft).toContainText('Choose a table.');
    await expect(place).toBeDisabled();
    // Free tables only, by area.
    await draft.getByRole('combobox', { name: 'Table' }).click();
    await page.getByRole('option', { name: `Table ${table.name} · 4 seats` }).click();
    await draft.getByRole('button', { name: 'More guests' }).click();
    // 2 × $9.00 + $22.00, and 8.875% on each line.
    await expect(draft).toContainText('Subtotal$40.00');
    await expect(draft).toContainText('Total$43.55');

    // ── Kept on this tablet, for Marco only; nothing is on the server ───────
    await page.getByRole('tab', { name: 'Floor plan' }).click();
    await page.getByRole('tab', { name: area }).click();
    await expect(page.getByRole('button', { name: `Table ${table.name}, free` })).toBeVisible();
    await page.reload();
    await signIn(page, 'Ana Costa', '4321');
    await page.getByRole('tab', { name: 'Order taking' }).click();
    await expect(draft).toContainText('Nothing yet.');
    await page.reload();
    await signIn(page, 'Marco Rossi', '1234');
    await page.getByRole('tab', { name: 'Order taking' }).click();
    await expect(draft).toContainText('Total$43.55');
    await expect(quantity).toContainText('2');
    await shot(page, 'order-taking-new');

    // ── A double tap on Place order makes one order ─────────────────────────
    await place.dblclick();
    const order = page.getByRole('complementary', { name: 'Order', exact: true });
    await expect(order.getByRole('heading', { name: `Table ${table.name}` })).toBeVisible();
    const floor = await read(`/locations/${locationId}/floor`);
    orderId = floor.tables.find((t: { id: string }) => t.id === table.id).order.id;
    const placed = await bill();
    expect(placed).toMatchObject({ covers: 3, pendingCount: 0, totalMinor: 4355 });
    expect(placed.lines.map((l: { quantity: number }) => l.quantity).sort()).toEqual([1, 2]);
    await expect(order).toContainText('Total$43.55');
    // The draft is used up.
    await page.getByRole('tab', { name: 'Order taking' }).click();
    await expect(draft).toContainText('Nothing yet.');

    // ── The kitchen: start, finish; the waiter hears it at the finish ───────
    const kitchen = await page.context().newPage();
    await kitchen.goto(KDS_APP);
    await kitchen.getByRole('button', { name: /^All stations: \d+ new/ }).click();
    const ticket = kitchen.getByRole('article', { name: `Ticket ${table.name}` });
    const inLane = (name: string) =>
      kitchen
        .getByRole('region', { name, exact: true })
        .getByRole('article', { name: `Ticket ${table.name}` });
    await expect(inLane('Start cooking')).toHaveCount(1);
    await expect(ticket).toContainText('Large');
    await ticket.getByRole('button', { name: `Start cooking: ${table.name}` }).click();
    await ticket.getByRole('button', { name: `Finish cooking: ${table.name}` }).click();
    await expect(inLane('Finish')).toBeVisible();
    const ready = page.getByRole('alert', { name: 'Ready to serve' });
    await expect(ready).toContainText(`Table ${table.name}`, SOON);

    // ── Bumped, and brought back: still finished ────────────────────────────
    await ticket.getByRole('button', { name: `Bump ticket: ${table.name}` }).click();
    await expect(ticket).toHaveCount(0);
    await kitchen.getByRole('button', { name: 'Recall last bumped' }).click();
    await expect(inLane('Finish')).toBeVisible();

    // ── Served: it leaves the kitchen screen by itself ──────────────────────
    await ready.getByRole('button', { name: new RegExp(`^Table ${table.name}`) }).click();
    await order.getByRole('button', { name: 'All served' }).click();
    await expect(ready).toBeHidden();
    await expect(ticket).toHaveCount(0, SOON);
    await kitchen.close();
    // The kitchen changed nothing on the bill.
    expect(await bill()).toMatchObject({ version: placed.version, totalMinor: 4355 });

    // ── Paid by card; the table is free again ───────────────────────────────
    await order.getByRole('button', { name: 'Pay $43.55' }).click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await page.getByRole('button', { name: 'Receipt' }).click();
    await expect(page.getByRole('article', { name: 'Receipt' })).toContainText('$43.55');
    expect((await bill()).status).toBe('paid');
  } finally {
    if (orderId) await putAway(request, owner, orderId);
    await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
  }
});

test('sold out, a new price, a table taken and a discount that is refused: nothing is placed without the waiter', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const read = async (url: string) =>
    (await request.get(`${API}${url}`, { headers: owner })).json();
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  await closeOpenDrawer(request, API, owner, locationId);
  const { locations } = await read('/locations');
  const businessId = locations.find((l: { id: string }) => l.id === locationId).businessId;
  const run = Date.now().toString(36).slice(-4);
  const tables: { id: string; name: string }[] = [];
  for (const name of [`T${run}`, `U${run}`])
    tables.push(
      await (
        await request.post(`${API}/locations/${locationId}/tables`, {
          headers: owner,
          data: {
            name,
            area: `E2E order ${run}`,
            seats: 2,
            posX: 20 + tables.length * 40,
            posY: 30,
          },
        })
      ).json(),
    );
  const [first, second] = tables as [(typeof tables)[0], (typeof tables)[0]];
  const discount = await (
    await request.post(`${API}/businesses/${businessId}/discounts`, {
      headers: owner,
      data: { name: `Half ${run}`, kind: 'percent', value: 500_000, includesAlcohol: true },
    })
  ).json();
  const orders: string[] = [];
  const override = `${API}/menu-items/${items.tiramisu.id}/overrides/${locationId}`;
  const sell = (id: string, isAvailable: boolean) =>
    request.put(`${API}/kds/items/${id}/availability`, { headers: KDS, data: { isAvailable } });

  try {
    await page.goto(TERMINAL);
    await signIn(page, 'Marco Rossi', '1234');
    await page.getByRole('tab', { name: 'Order taking' }).click();
    const menu = page.getByRole('region', { name: 'Menu' });
    const draft = page.getByRole('complementary', { name: 'Current order' });
    const place = draft.getByRole('button', { name: 'Place order' });
    await menu.getByRole('searchbox').fill('e2e');
    for (const key of ['bruschetta', 'lasagne', 'tiramisu'] as const)
      await menu.getByRole('button', { name: new RegExp(`^${items[key].name}`) }).click();
    await draft.getByRole('combobox', { name: 'Table' }).click();
    await page.getByRole('option', { name: new RegExp(`^Table ${first.name} `) }).click();
    await expect(draft).toContainText('Subtotal$38.00');

    // ── Meanwhile: the lasagne is gone and the tiramisu costs more ──────────
    expect((await sell(items.lasagne.id, false)).ok()).toBe(true);
    const changed = await request.put(override, {
      headers: owner,
      data: { priceMinor: 1200, isAvailable: true },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    await expect(draft).toContainText(`${items.lasagne.name} is sold out.`, SOON);
    await expect(draft).toContainText(`${items.tiramisu.name} costs $12.00 now, not $10.00.`);
    await expect(place).toBeDisabled();
    await expect(draft).toContainText('Decide about the marked items first.');
    await shot(page, 'order-taking-changed');
    const row = (name: string) => draft.getByRole('listitem').filter({ hasText: name });
    await row(items.lasagne.name).getByRole('button', { name: 'Take it off' }).click();
    await row(items.tiramisu.name).getByRole('button', { name: 'Use $12.00' }).click();
    await expect(draft).toContainText('Subtotal$21.00');

    // ── A discount above the staff limit: the manager's PIN places it ───────
    await draft.getByRole('button', { name: 'Discount: none' }).click();
    const choose = page.getByRole('dialog', { name: 'Discount' });
    await choose.getByRole('radio', { name: new RegExp(`Half ${run}`) }).click();
    await choose.getByRole('button', { name: 'Give $10.50 off' }).click();
    await expect(draft).toContainText('−$10.50');
    await place.click();
    const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
    await approve.getByRole('radio').nth(0).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('9999');
    await approve.getByRole('button', { name: 'Approve and place order' }).click();
    await expect(approve.getByRole('alert')).toBeVisible();
    await shot(page, 'order-taking-wrong-pin');
    const free = async (id: string) =>
      (await read(`/locations/${locationId}/floor`)).tables.find((t: { id: string }) => t.id === id)
        .order;
    expect(await free(first.id)).toBeNull();
    await approve.getByRole('button', { name: 'Cancel' }).click();
    await expect(draft).toContainText('Total$11.43'); // kept as it was

    // ── The table is taken by somebody else ─────────────────────────────────
    const other = await (
      await request.post(`${API}/orders`, {
        headers: owner,
        data: { locationId, type: 'dine_in', tableId: first.id, covers: 2 },
      })
    ).json();
    orders.push(other.id);
    await place.click();
    // The tablet may have seen it on the floor already; if not, the manager's yes finds it out.
    const taken = page.getByRole('dialog', { name: `Table ${first.name} has been taken` });
    await expect(taken.or(approve)).toBeVisible();
    if (await approve.isVisible()) {
      await approve.getByRole('radio').nth(0).click();
      await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
      await page.keyboard.type('4321');
      await approve.getByRole('button', { name: 'Approve and place order' }).click();
    }
    await expect(taken).toBeVisible();
    await shot(page, 'order-taking-table-taken');
    await expect(taken.getByRole('button', { name: 'Open that bill' })).toBeVisible();
    await taken.getByRole('button', { name: 'Choose another table' }).click();
    expect((await read(`/orders/${other.id}`)).lines).toEqual([]);

    // ── Another table, the right PIN: one order, with its discount ──────────
    await draft.getByRole('combobox', { name: 'Table' }).click();
    await expect(
      page.getByRole('option', { name: new RegExp(`^Table ${first.name} `) }),
    ).toHaveCount(0);
    await page.getByRole('option', { name: new RegExp(`^Table ${second.name} `) }).click();
    await place.click();
    await approve.getByRole('radio').nth(0).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await approve.getByRole('button', { name: 'Approve and place order' }).click();
    const order = page.getByRole('complementary', { name: 'Order', exact: true });
    await expect(order.getByRole('heading', { name: `Table ${second.name}` })).toBeVisible();
    await expect(order.getByTestId('discount-row')).toContainText('−$10.50');
    const placed = await free(second.id);
    orders.push(placed.id);
    expect(await read(`/orders/${placed.id}`)).toMatchObject({
      subtotalMinor: 1050,
      discountMinor: 1050,
      pendingCount: 0,
    });

    // ── Cleared only after a yes ────────────────────────────────────────────
    await page.getByRole('tab', { name: 'Order taking' }).click();
    await draft.getByRole('radio', { name: 'Takeaway' }).click();
    await menu.getByRole('button', { name: new RegExp(`^${items.bruschetta.name}`) }).click();
    await draft.getByRole('button', { name: 'Clear the order' }).click();
    const sure = page.getByRole('dialog', { name: 'Clear this order?' });
    await sure.getByRole('button', { name: 'Keep it' }).click();
    await expect(draft).toContainText('Subtotal$9.00');
    await draft.getByRole('button', { name: 'Clear the order' }).click();
    await sure.getByRole('button', { name: 'Clear the order' }).click();
    await expect(draft).toContainText('Nothing yet.');
  } finally {
    await sell(items.lasagne.id, true);
    await request.delete(override, { headers: owner });
    for (const id of orders) await putAway(request, owner, id);
    for (const t of tables)
      await request.patch(`${API}/tables/${t.id}`, { headers: owner, data: { isActive: false } });
    await request.put(`${API}/discounts/${discount.id}`, {
      headers: owner,
      data: {
        name: discount.name,
        kind: discount.kind,
        value: discount.value,
        includesAlcohol: discount.includesAlcohol,
        isActive: false,
      },
    });
  }
});

test('a delivery: its address is asked for, the kitchen sees the first name, and the receipt says where it goes', async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const read = async (url: string) =>
    (await request.get(`${API}${url}`, { headers: owner })).json();
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  await closeOpenDrawer(request, API, owner, locationId);
  const guest = `Lucia${Date.now().toString(36).slice(-4)} Bianchi`;
  const first = guest.split(' ')[0]!;
  let orderId = '';

  try {
    await page.goto(TERMINAL);
    await signIn(page, 'Marco Rossi', '1234');
    await page.getByRole('tab', { name: 'Order taking' }).click();
    const menu = page.getByRole('region', { name: 'Menu' });
    const draft = page.getByRole('complementary', { name: 'Current order' });
    const place = draft.getByRole('button', { name: 'Place order' });
    await menu.getByRole('searchbox').fill('e2e');
    await menu.getByRole('button', { name: new RegExp(`^${items.bruschetta.name}`) }).click();

    // ── Choosing Delivery asks where it goes; without it nothing is placed ──
    await draft.getByRole('radio', { name: 'Delivery' }).click();
    const where = page.getByRole('dialog', { name: 'Where does it go?' });
    await where.getByRole('button', { name: 'Cancel' }).click();
    await expect(draft).toContainText('Add the name, phone number and address.');
    await expect(place).toBeDisabled();
    await expect(draft.getByRole('combobox', { name: 'Table' })).toHaveCount(0);
    await draft.getByRole('button', { name: 'Deliver to: nobody yet' }).click();
    await where.getByLabel('Name').fill(guest);
    await where.getByRole('button', { name: 'Save' }).click();
    await expect(where).toContainText('Type a phone number');
    await expect(where).toContainText('Type an address');
    await where.getByLabel('Phone').fill('212 555 0100');
    await where.getByLabel('Address').fill('5 Bank Street');
    await shot(page, 'order-taking-delivery-window');
    await where.getByRole('button', { name: 'Save' }).click();
    await expect(draft.getByRole('button', { name: `Deliver to: ${guest}` })).toBeVisible();
    await expect(draft).toContainText('(212) 555-0100 · 5 Bank Street');
    await expect(draft).toContainText('Total$9.80');
    await shot(page, 'order-taking-delivery');

    // ── Placed: the open order shows it, and a mistake is corrected there ───
    await place.click();
    const order = page.getByRole('complementary', { name: 'Order', exact: true });
    await expect(order.getByRole('heading', { name: 'Delivery' })).toBeVisible();
    const to = order.getByRole('group', { name: 'Deliver to' });
    await expect(to).toContainText('5 Bank Street');
    orderId = (await read(`/locations/${locationId}/floor`)).takeaways.find(
      (o: { delivery: { name: string } | null }) => o.delivery?.name === guest,
    ).id;
    await to.getByRole('button', { name: 'Change where it goes' }).click();
    await where.getByLabel('Address').fill('7 Bank Street');
    await where.getByRole('button', { name: 'Save' }).click();
    await expect(to).toContainText('7 Bank Street');
    await shot(page, 'order-open-delivery');
    const placed = await read(`/orders/${orderId}`);
    expect(placed).toMatchObject({ type: 'delivery', tableId: null, pendingCount: 0 });
    const title = `Delivery #${placed.orderNumber}`;

    // ── The kitchen: Delivery and the first name, and nothing more of them ──
    const kitchen = await page.context().newPage();
    await kitchen.setViewportSize({ width: 1440, height: 1004 });
    await kitchen.goto(KDS_APP);
    await kitchen.getByRole('button', { name: /^All stations: \d+ new/ }).click();
    const ticket = kitchen.getByRole('article', { name: `Ticket ${title}` });
    await expect(ticket).toContainText(`For ${first}`);
    await expect(kitchen.locator('body')).not.toContainText('Bianchi');
    await expect(kitchen.locator('body')).not.toContainText('Bank Street');
    await ticket.scrollIntoViewIfNeeded();
    await shot(kitchen, 'kitchen-delivery');
    await ticket.getByRole('button', { name: `Start cooking: ${title}` }).click();
    await ticket.getByRole('button', { name: `Finish cooking: ${title}` }).click();
    await ticket.getByRole('button', { name: `Bump ticket: ${title}` }).click();
    await expect(ticket).toHaveCount(0);
    await kitchen.close();

    // ── My tables has a group for it ────────────────────────────────────────
    await page.getByRole('tab', { name: 'Floor plan' }).click();
    const mine = page.getByRole('complementary', { name: 'My tables' });
    const group = mine.getByRole('region', { name: 'Delivery' });
    await expect(group).toContainText(guest);
    await expect(mine).not.toContainText('Bank Street');
    await group.scrollIntoViewIfNeeded();
    await shot(page, 'floor-delivery');
    await group.getByRole('button', { name: new RegExp(`^${title}`) }).click();

    // ── Paid on the till; the receipt says where it goes ────────────────────
    await order.getByRole('button', { name: 'Pay $9.80' }).click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await page.getByRole('button', { name: 'Receipt' }).click();
    const receipt = page.getByRole('article', { name: 'Receipt' });
    for (const part of ['Delivery', guest, '(212) 555-0100', '7 Bank Street', '$9.80'])
      await expect(receipt).toContainText(part);
    await shot(page, 'receipt-delivery');
    expect((await read(`/orders/${orderId}`)).status).toBe('paid');

    // ── A Relay from before deliveries: the button is off, and says why ─────
    await page.route('**/api/v1/venue', (route) =>
      route.fulfill({ json: { mode: 'relay', features: ['place'] } }),
    );
    await page.reload();
    await signIn(page, 'Marco Rossi', '1234');
    await page.getByRole('tab', { name: 'Order taking' }).click();
    await expect(draft.getByRole('radio', { name: 'Takeaway' })).toBeEnabled();
    await expect(draft.getByRole('radio', { name: 'Delivery' })).toBeDisabled();
    await expect(draft).toContainText('Delivery is off: the Relay needs an update.');
    await shot(page, 'order-taking-delivery-off');
  } finally {
    if (orderId) await putAway(request, owner, orderId);
  }
});
