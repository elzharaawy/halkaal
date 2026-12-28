import { expect, test, type Page, type Response } from '@playwright/test';
import path from 'node:path';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const STOREFRONT = `http://localhost:${process.env.E2E_STOREFRONT_PORT ?? 4174}`;
const SLUG = 'nonnas-camden-e2e';
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;

/**
 * What the guest's browser exchanged with the storefront, for failure messages (CI keeps only the message): each POST
 * and data request, its status and the start of its answer, and errors the page threw.
 */
const trail: string[] = [];
const watched = new WeakSet<Page>();
function watch(page: Page) {
  if (watched.has(page)) return;
  watched.add(page);
  page.on('response', (r) => {
    const url = new URL(r.url());
    if (!r.url().startsWith(STOREFRONT)) return;
    // The page itself too: a full page load where a step within the page was expected explains a lot.
    if (r.request().isNavigationRequest())
      return void trail.push(`page ${url.pathname} ${r.status()}`);
    if (r.request().method() !== 'POST' && !url.pathname.endsWith('.data')) return;
    void r
      .text()
      .catch(() => '')
      .then((body) =>
        trail.push(
          `${r.request().method()} ${url.pathname} ${r.status()} ${body.replace(/\s+/g, ' ').slice(0, 160)}`,
        ),
      );
  });
  page.on('requestfailed', (r) => {
    if (r.url().startsWith(STOREFRONT))
      trail.push(`failed: ${r.method()} ${new URL(r.url()).pathname} ${r.failure()?.errorText}`);
  });
  page.on('pageerror', (e) => trail.push(`page error: ${e.message}`));
}
async function explained(page: Page, check: () => Promise<void>) {
  try {
    await check();
  } catch (error) {
    const text = await page
      .locator('body')
      .innerText()
      .catch(() => '');
    throw new Error(
      `${(error as Error).message}\n--- storefront exchanges (latest last):\n${trail.slice(-12).join('\n')}\n--- page:\n${text.slice(-700)}`,
      { cause: error },
    );
  }
}

/** A page left open drops an item sold out meanwhile, and an order with it in cannot be placed; without a reload. */
async function leftOpenDropsSoldOut(page: Page) {
  const guest = await page.context().newPage();
  await guest.clock.install();
  await guest.goto(`${STOREFRONT}/${SLUG}?left-open=1`);
  const signIn = await (await page.request.post(`${API}/auth/login`, { data: OWNER })).json();
  const asOwner = { authorization: `Bearer ${signIn.accessToken}` };
  const { locations } = await (
    await page.request.get(`${API}/locations`, { headers: asOwner })
  ).json();
  const venue = locations.find((l: { name: string }) => l.name === 'Camden High St');
  const online = await (await page.request.get(`${API}/public/storefronts/${SLUG}/menu`)).json();
  const soldOut = online.categories[0].items[0] as { id: string; name: string };
  const setOnSale = async (isAvailable: boolean) => {
    const done = await page.request.put(
      `${API}/locations/${venue.id}/items/${soldOut.id}/availability`,
      { headers: asOwner, data: { isAvailable } },
    );
    expect(done.ok(), await done.text()).toBe(true);
  };
  const shown = guest.getByTestId('menu-item').filter({ hasText: soldOut.name });
  await expect(shown).toHaveCount(1);
  await shown.getByRole('button').click();
  await guest
    .getByRole('dialog')
    .getByRole('button', { name: /^Add to order/ })
    .click();
  await expect(guest.getByTestId('total')).toHaveText(/^\$\d+\.\d{2}$/);
  await setOnSale(false);
  try {
    // The page asks every 30 s (its clock is run ahead here), and the site shares one answer for 10 real seconds: an ask
    // that got the shared one from before is followed by the next, never by a reload.
    await expect(async () => {
      await guest.clock.runFor(31_000);
      await expect(shown).toHaveCount(0, { timeout: 2_000 });
    }).toPass({ timeout: 25_000 });
    await expect(guest.getByRole('button', { name: 'Checkout' })).toBeDisabled();
  } finally {
    await setOnSale(true);
  }
  await guest.getByRole('button', { name: /^One fewer/ }).click();
  await guest.close();
}

/** Turns pickup or table orders on or off on HQ's Storefront page. */
async function setSwitch(page: Page, name: 'Pickup orders' | 'Table orders', on: boolean) {
  const toggle = page
    .getByRole('region', { name: 'What guests can order' })
    .getByRole('switch', { name });
  await expect(toggle).toBeEnabled();
  if ((await toggle.isChecked()) !== on) await toggle.click();
  await expect(
    page.getByTestId(name === 'Pickup orders' ? 'switched-pickupOrders' : 'switched-tableOrders'),
  ).toContainText(on ? 'Turned on by' : 'Turned off by');
  await expect(toggle).toBeChecked({ checked: on });
}

/** One item into the basket and through checkout (pay at pickup); answers the status page's address. */
async function placeOrder(page: Page, name: string): Promise<string> {
  // Every quote and checkout answer (a checkout's holds the guest's status link) is never cached.
  const posts: { url: string; cache: string | undefined }[] = [];
  const onResponse = (r: Response) => {
    if (r.request().method() === 'POST' && r.url().startsWith(STOREFRONT))
      posts.push({ url: r.url(), cache: r.headers()['cache-control'] });
  };
  page.on('response', onResponse);
  watch(page);
  await page.goto(`${STOREFRONT}/${SLUG}`);
  await page.getByTestId('menu-item').first().getByRole('button').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Add to order/ })
    .click();
  await expect(page.getByTestId('total')).toHaveText(/^\$\d+\.\d{2}$/);
  await page.getByRole('button', { name: 'Checkout' }).click();
  const form = page.getByRole('form', { name: 'Checkout' });
  // The guest is told what happens to their details, before ordering and on the order page.
  await expect(form.getByTestId('privacy-notice')).toContainText('deleted 90 days after you order');
  // The optional e-mail says what it is for (slice 9): two e-mails about this order, deleted after 90 days.
  await expect(form.getByText(/No marketing\. The address is deleted 90 days/)).toBeVisible();
  await form.getByLabel('E-mail').fill('e2e.guest@example.test');
  await form.getByLabel('First name').fill(name);
  // A new number each run, so the cap on open orders per phone never bites on a reused database.
  await form.getByLabel('Phone').fill(`(212) 555-${String(Date.now() % 10_000).padStart(4, '0')}`);
  await form.getByRole('button', { name: /^Place order/ }).dblclick();
  await expect(page).toHaveURL(new RegExp(`/${SLUG}/orders/[A-Za-z0-9_-]{43}$`));
  await explained(page, () =>
    expect(page.getByTestId('order-status')).toHaveText(
      'Waiting for the restaurant to confirm your order.',
    ),
  );
  await expect(page.getByTestId('privacy-notice')).toContainText('deleted 90 days after you order');
  page.off('response', onResponse);
  expect(posts.length).toBeGreaterThan(1);
  for (const p of posts) expect(p.cache, p.url).toBe('no-store');
  return page.url();
}

// Phase 7 slices 3-6: set up the demo location's storefront in HQ, publish it, see the guest page with its menu and
// security headers, unpublish it again (it is left unpublished).
test('storefront: set up, publish, the guest page with its menu and headers, unpublish', async ({
  page,
}) => {
  test.setTimeout(60_000); // about 30 s on a quiet machine
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await page.goto('/locations');
  await page
    .getByRole('row', { name: /Camden High St/ })
    .first()
    .getByRole('link', { name: 'Storefront' })
    .click();
  await expect(page.getByRole('heading', { name: /Storefront: Camden High St/ })).toBeVisible();

  await page.getByLabel('Web address').fill(SLUG);
  await page.getByLabel('Name shown').fill("Nonna's Kitchen");
  await page.getByLabel('About').fill('Fresh pasta, made every morning');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

  // Two periods a day that meet at noon, every day, so the page reads "Open today" whenever the test runs.
  for (const day of [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ]) {
    await page.getByLabel(`${day} opens`).fill('00:00');
    await page.getByLabel(`${day} closes`).fill('12:00');
    if ((await page.getByLabel(`${day} 2 opens`).count()) === 0)
      await page.getByRole('button', { name: `Add hours on ${day}` }).click();
    await page.getByLabel(`${day} 2 opens`).fill('12:00');
    await page.getByLabel(`${day} 2 closes`).fill('24:00');
  }
  // A late period past midnight is marked "next day"; this one overlaps Saturday afternoon, so it is refused.
  await page.getByRole('button', { name: 'Add hours on Saturday' }).click();
  await page.getByLabel('Saturday 3 opens').fill('20:00');
  await page.getByLabel('Saturday 3 closes').fill('03:00');
  await expect(
    page.getByRole('row').filter({ has: page.getByLabel('Saturday 3 closes') }),
  ).toContainText('next day');
  await page.getByRole('button', { name: 'Save hours' }).click();
  await expect(
    page.getByText('Saturday 12:00 – 24:00 overlaps Saturday 20:00 – 03:00'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Remove Saturday 3 hours' }).click();
  await expect(page.getByLabel('Saturday 3 opens')).toHaveCount(0);
  const savedHours = page.waitForResponse((r) => r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save hours' }).click();
  await savedHours;
  await page.reload();
  await expect(page.getByLabel('Sunday 2 closes')).toHaveValue('24:00');
  await expect(page.getByLabel('Monday opens')).toHaveValue('00:00');

  // Exact: "Unpublish" (a retry finds the page published) must not match.
  const publish = page.getByRole('button', { name: 'Publish', exact: true });
  if (await publish.isVisible()) await publish.click();
  await expect(page.getByText(`Published at ${STOREFRONT}/${SLUG}`)).toBeVisible();

  // A page starts as a menu only: pickup is off until somebody turns it on. (Left on by a run that failed: off first.)
  const pickup = page.getByRole('switch', { name: 'Pickup orders' });
  if (await pickup.isChecked()) await setSwitch(page, 'Pickup orders', false);
  await page.goto(`${STOREFRONT}/${SLUG}?pickup=off`);
  await page.getByTestId('menu-item').first().getByRole('button').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: /Add to order/ })).toHaveCount(
    0,
  );
  await page.goBack();
  await setSwitch(page, 'Pickup orders', true);

  // The guest page: its own site, the menu by category, no HQ data, strict headers.
  const csp: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) csp.push(m.text());
  });
  watch(page);
  const res = await page.goto(`${STOREFRONT}/${SLUG}`);
  expect(res?.status()).toBe(200);
  const h = res!.headers();
  expect(h['content-security-policy']).toMatch(/script-src 'self' 'nonce-[^']+'(;|$)/);
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
  // The page carries its own CSP nonce: the guest's browser may keep it, shared caches may not.
  expect(h['cache-control']).toBe('private, max-age=15');
  await expect(page.getByRole('heading', { level: 1, name: "Nonna's Kitchen" })).toBeVisible();
  await expect(page.getByTestId('today')).toHaveText('Open today 00:00 – 12:00, 12:00 – 24:00');
  await expect(page.getByText('Fresh pasta, made every morning')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Menu categories' })).toBeVisible();
  await expect(page.getByTestId('menu-item').first()).toBeVisible();
  await expect(page.getByText('Prices are before tax; tax is added at checkout.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('owner@harbour.test');
  expect(csp).toEqual([]);

  // HQ > QR codes: one for the location and one per table. A table's opens the menu only: nothing to order with.
  await page.goto('/qr-codes');
  await expect(page.getByRole('heading', { name: 'QR codes', exact: true })).toBeVisible();
  const codes = page.getByRole('list', { name: 'QR codes' }).getByRole('listitem');
  await expect(codes.first().getByRole('img', { name: 'QR code: Camden High St' })).toBeVisible();
  await expect(codes.first().getByRole('link')).toHaveAttribute('href', `${STOREFRONT}/${SLUG}`);
  const tableCode = codes.nth(1).getByRole('link');
  await expect(tableCode).toHaveAttribute('href', new RegExp(`/${SLUG}\\?table=[0-9a-f-]{36}$`));
  await page.getByRole('button', { name: 'Location', exact: true }).click();
  await expect(codes).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Print 1 code' })).toBeVisible();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  // On paper: the codes, without HQ around them, dark on white also from the dark theme.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(codes.first()).toBeVisible();
  await page.emulateMedia({ media: null });
  if (process.env.SIDEBAR_SHOTS)
    await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'qr-codes.png') });
  await page.goto((await tableCode.getAttribute('href'))!);
  await expect(page.getByRole('note')).toContainText('To order, ask your server.');
  await page.getByTestId('menu-item').first().getByRole('button').click();
  await expect(page.getByRole('dialog')).toContainText('To order, ask your server.');
  await expect(page.getByRole('dialog').getByRole('button', { name: /Add to order/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: 'Checkout' })).toHaveCount(0);
  if (process.env.SIDEBAR_SHOTS)
    await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'table-menu.png') });
  await page.goto(`${STOREFRONT}/${SLUG}`);

  await leftOpenDropsSoldOut(page);

  // Slice 4: the basket. An item into it through its dialog, priced by the server with tax; it stays after a reload.
  await page.getByTestId('menu-item').first().getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'One more' }).click();
  await dialog.getByRole('button', { name: /^Add to order/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('basket-line')).toHaveCount(1);
  await expect(page.getByTestId('basket-line')).toContainText('2 ×');
  await explained(page, () => expect(page.getByTestId('tax')).toHaveText(/^\$\d+\.\d{2}$/));
  await expect(page.getByTestId('total')).toHaveText(/^\$\d+\.\d{2}$/);
  await expect(page.getByRole('combobox')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Checkout' })).toBeEnabled();
  await page.reload();
  await expect(page.getByTestId('basket-line')).toHaveCount(1);
  await page.getByRole('button', { name: /^One fewer/ }).click();
  await page.getByRole('button', { name: /^One fewer/ }).click();
  await expect(page.getByTestId('basket-line')).toHaveCount(0);
  await expect(page.getByText('Choose something from the menu.')).toBeVisible();
  expect(csp).toEqual([]);

  // Slice 6, pay at pickup: checkout with a name and phone (a double click places one order), the guest's status page,
  // staff reject one and accept another in HQ, the till takes the payment.
  const runName = `E2E Guest ${Date.now() % 100_000}`;
  // On a slow line the page is still refreshing after the checkout's answer, and the order page's route is not known yet:
  // the guest must still end on the order page, not on an empty basket under the order's address.
  const slow = async (glob: string, ms: number) =>
    page.route(glob, async (route) => {
      if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, ms));
      await route.continue();
    });
  await slow(`${STOREFRONT}/${SLUG}.data*`, 300);
  await slow(`${STOREFRONT}/__manifest*`, 900);
  const rejectUrl = await placeOrder(page, `${runName} A`);
  await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByTestId('basket-line')).toHaveCount(0);
  const statusPage = await page.reload();
  expect(statusPage!.headers()['cache-control']).toBe('no-store');
  expect(statusPage!.headers()['referrer-policy']).toBe('no-referrer');
  expect(statusPage!.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  const acceptUrl = await placeOrder(page, `${runName} B`);
  expect(csp).toEqual([]);

  const staffPage = await page.goto('/online-orders');
  // HQ pages show guests' names and phones: never cached.
  expect(staffPage!.headers()['cache-control']).toBe('private, no-store');
  await expect(page.getByRole('heading', { name: 'Online orders' })).toBeVisible();
  const rowA = page.getByTestId('online-order').filter({ hasText: `${runName} A` });
  const rowB = page.getByTestId('online-order').filter({ hasText: `${runName} B` });
  await expect(rowA).toHaveCount(1);
  await expect(rowB).toHaveCount(1);
  await expect(rowA).toContainText('Waiting');
  await rowA.getByRole('button', { name: /^Reject/ }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Kitchen closing early tonight');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject order' }).click();
  await expect(rowA).toContainText('Rejected');
  await rowB.getByRole('button', { name: /^Accept/ }).click();
  await expect(rowB).toContainText('Accepted');
  await expect(rowB).toContainText(/#\d+/);

  await page.goto(rejectUrl);
  await expect(page.getByTestId('order-status')).toHaveText(
    'The restaurant could not take your order.',
  );
  await expect(page.getByText('“Kitchen closing early tonight”')).toBeVisible();
  await page.goto(acceptUrl);
  await expect(page.getByTestId('order-status')).toHaveText(/^Order #\d+ is in the kitchen\.$/);

  // Paid at the till like any order (here through the API, as the terminal does): the page says so.
  const login = await (await page.request.post(`${API}/auth/login`, { data: OWNER })).json();
  const auth = { authorization: `Bearer ${login.accessToken}` };
  const { locations } = await (
    await page.request.get(`${API}/locations`, { headers: auth })
  ).json();
  const camden = locations.find((l: { name: string }) => l.name === 'Camden High St');
  const online = await (
    await page.request.get(`${API}/locations/${camden.id}/online-orders`, { headers: auth })
  ).json();
  const accepted = online.orders.find((o: { guestName: string }) => o.guestName === `${runName} B`);
  const paid = await page.request.post(`${API}/orders/${accepted.orderId}/payments`, {
    headers: auth,
    data: { method: 'card', amountMinor: accepted.totalMinor, reference: 'E2E1' },
  });
  expect(paid.status()).toBe(201);
  await page.reload();
  await expect(page.getByTestId('order-status')).toHaveText(/^Order #\d+ is paid\. Enjoy!$/);
  // The status page of an unknown order is a plain 404.
  const noOrder = await page.goto(`${STOREFRONT}/${SLUG}/orders/${'A'.repeat(43)}`);
  expect(noOrder?.status()).toBe(404);

  // On the terminal: the alert for a new order, accept it there, close it as not collected (Marco needs Ana's PIN),
  // reject another with a reason, and the pause switch.
  const terminalUrl = await placeOrder(page, `${runName} C`);
  await placeOrder(page, `${runName} D`);
  const till = await page.context().newPage();
  await till.goto(TERMINAL);
  await till.getByRole('button', { name: /Marco Rossi/ }).click();
  await till.getByRole('group', { name: 'Enter your PIN' }).focus();
  await till.keyboard.type('1234');
  await till.keyboard.press('Enter');
  const alert = till.getByRole('alert').filter({ hasText: /online order/ });
  await expect(alert).toBeVisible();
  await alert.getByRole('button', { name: 'Review' }).click();
  await expect(till.getByRole('heading', { name: /^Waiting to accept/ })).toBeVisible();
  await till.getByRole('button', { name: `Accept ${runName} C's order` }).click();
  await expect(till.getByText(`Accepted ${runName} C's order`)).toBeVisible();
  await till.getByRole('button', { name: `Reject ${runName} D's order` }).click();
  const reject = till.getByRole('dialog');
  await reject.getByRole('radio', { name: 'Kitchen too busy' }).click();
  await reject.getByRole('button', { name: 'Reject order' }).click();
  await expect(reject).toBeHidden();
  await expect(alert).toBeHidden();
  const collect = till.getByTestId('online-collect').filter({ hasText: `${runName} C` });
  await expect(collect).toBeVisible();
  await collect.getByRole('button', { name: `${runName} C's order was not collected` }).click();
  const approve = till.getByRole('dialog', { name: 'Manager approval needed' });
  await approve.getByRole('radio', { name: 'Guest did not come' }).click();
  await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await till.keyboard.type('4321');
  await approve.getByRole('button', { name: 'Approve and close' }).click();
  await expect(approve).toBeHidden();
  await expect(till.getByText(`Closed ${runName} C's order as not collected`)).toBeVisible();
  await expect(collect).toHaveCount(0);
  await till.getByRole('button', { name: 'Pause online orders for 15 minutes' }).click();
  await expect(till.getByText(/^Paused until \d{2}:\d{2}$/)).toBeVisible();
  await page.goto(`${STOREFRONT}/${SLUG}?paused=1`);
  await expect(page.getByText(/paused/i).first()).toBeVisible();
  await till.getByRole('button', { name: 'Take orders again' }).click();
  await expect(till.getByText('Taking online orders', { exact: true })).toBeVisible();
  await till.close();
  await page.goto(terminalUrl);
  await expect(page.getByTestId('order-status')).toHaveText(
    /^Order #\d+ was not collected, so the restaurant closed it\.$/,
  );

  // Pickup off and unpublished again: the guest page is gone, like an unknown address.
  await page.goto('/locations');
  await page
    .getByRole('row', { name: /Camden High St/ })
    .first()
    .getByRole('link', { name: 'Storefront' })
    .click();
  await setSwitch(page, 'Pickup orders', false);
  await page.getByRole('button', { name: 'Unpublish' }).click();
  await expect(page.getByText(/Not published/)).toBeVisible();
  // Browsers may keep the published page for its 15 s (Cache-Control); a new URL asks the site again.
  const gone = await page.goto(`${STOREFRONT}/${SLUG}?after=unpublish`);
  expect(gone?.status()).toBe(404);
  expect(gone!.headers()['cache-control']).toBe('no-store');
  await expect(
    page.getByRole('heading', { name: 'We couldn’t find that restaurant' }),
  ).toBeVisible();
  const unknown = await page.goto(`${STOREFRONT}/no-such-restaurant`);
  expect(unknown?.status()).toBe(404);
  expect(unknown!.headers()['cache-control']).toBe('no-store');

  // The site's root and its files carry the basic headers too; files built with a hash are kept for a year.
  const home = await page.goto(`${STOREFRONT}/`);
  expect(home!.headers()['cache-control']).toBe('private, max-age=300');
  expect(home!.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  const asset = await page
    .locator('link[rel="modulepreload"][href*="/assets/"]')
    .first()
    .getAttribute('href');
  const file = await page.request.get(new URL(asset!, STOREFRONT).href);
  expect(file.status()).toBe(200);
  expect(file.headers()['x-content-type-options']).toBe('nosniff');
  expect(file.headers()['x-frame-options']).toBe('DENY');
  expect(file.headers()['cache-control']).toContain('immutable');
});

// Phase 8 slice 7: a guest scans the code on the table and sends an order; the waiter accepts it onto the table's bill at
// the till, or says why not; a renewed code stops the printed one; the report shows who answered.
test('table orders: scan, send, answer at the till, renew the code', async ({ page, browser }) => {
  const signIn = await (await page.request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${signIn.accessToken}` };
  const call = async <T>(method: 'get' | 'post' | 'put' | 'patch', url: string, body?: unknown) => {
    const res = await page.request[method](`${API}${url}`, {
      headers,
      ...(body === undefined ? {} : { data: body }),
    });
    expect(res.ok(), `${method} ${url}: ${await res.text()}`).toBe(true);
    return (await res.json()) as T;
  };
  const { locations } = await call<{ locations: { id: string; name: string }[] }>(
    'get',
    '/locations',
  );
  const venue = locations.find((l) => l.name === 'Camden High St')!.id;
  await call('put', `/locations/${venue}/storefront`, {
    slug: SLUG,
    displayName: "Nonna's Kitchen",
  });
  await call('put', `/locations/${venue}/storefront/hours`, {
    weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      opensMinute: 0,
      closesMinute: 1440,
    })),
    closedDays: [],
  });
  await call('post', `/locations/${venue}/storefront/publish`, { published: true });
  const seat = `Q${String(Date.now() % 100_000)}`;
  const { id: tableId } = await call<{ id: string }>('post', `/locations/${venue}/tables`, {
    name: seat,
    area: 'E2E QR',
    seats: 2,
  });
  const billNow = async () => {
    const floor = await call<{
      tables: { id: string; order: { id: string; covers: number; totalMinor: number } | null }[];
    }>('get', `/locations/${venue}/floor`);
    return floor.tables.find((t) => t.id === tableId)!.order;
  };
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await page.goto(`/locations/${venue}/storefront`);
    await setSwitch(page, 'Table orders', true);
    await expect(page.getByText(/old ones open the menu only/)).toBeVisible();

    const card = page
      .getByRole('list', { name: 'QR codes' })
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: `Table ${seat}`, exact: true }) });
    await page.goto('/qr-codes');
    await expect(card).toContainText('Scan to order');
    const address = (await card.getByRole('link').getAttribute('href'))!;
    expect(address).toMatch(new RegExp(`/${SLUG}/t/[A-Za-z0-9_-]{22}$`));

    const guest = await phone.newPage();
    const csp: string[] = [];
    guest.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) csp.push(m.text());
    });
    watch(guest);
    const scanned = (await guest.goto(address))!;
    // The address is a secret: kept by nobody, passed on to nobody, in no search engine.
    expect(scanned.headers()['cache-control']).toBe('no-store');
    expect(scanned.headers()['referrer-policy']).toBe('no-referrer');
    expect(scanned.headers()['x-robots-tag']).toBe('noindex');
    await expect(guest.getByRole('note')).toContainText(`You are at Table ${seat}`);
    const order = async () => {
      await guest.getByTestId('menu-item').first().getByRole('button').click();
      await guest
        .getByRole('dialog')
        .getByRole('button', { name: /^Add to order/ })
        .click();
      const send = guest.getByRole('button', { name: /^Send to the waiter · \$\d+\.\d{2}$/ });
      await explained(guest, () => expect(send).toBeEnabled());
      await send.dblclick();
      await expect(guest.getByText('Sent. Choose more whenever you like.')).toBeVisible();
    };
    const sent = guest.getByTestId('sent');
    await order();
    await expect(sent).toHaveCount(1);
    await expect(sent.first()).toContainText('Waiting for the waiter');

    const till = await page.context().newPage();
    await till.goto(TERMINAL);
    await till.getByRole('button', { name: /Marco Rossi/ }).click();
    await till.getByRole('group', { name: 'Enter your PIN' }).focus();
    await till.keyboard.type('1234');
    await till.keyboard.press('Enter');
    const alert = till.getByRole('alert').filter({ hasText: `Table ${seat}` });
    await alert.getByRole('button', { name: 'Answer' }).click();
    const waiting = till.getByTestId('table-waiting').filter({ hasText: `Table ${seat}` });
    await expect(waiting).toContainText('Opens a new bill');
    if (process.env.SIDEBAR_SHOTS) {
      await till.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'till-table.png') });
      await guest.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'guest-table.png') });
    }
    await waiting.getByRole('button', { name: `More guests at table ${seat}` }).click();
    await waiting.getByRole('button', { name: `Accept table ${seat}'s order` }).click();
    await expect(till.getByRole('status').filter({ hasText: 'with the kitchen' })).toBeVisible();
    await expect(sent.first()).toContainText('Accepted', { timeout: 20_000 });
    const bill = await billNow();
    expect(bill!.covers).toBe(2);

    // The next one is not accepted: the guest reads why, and the bill stays as it was.
    await order();
    await expect(sent).toHaveCount(2);
    await expect(waiting).toContainText('Goes on bill');
    await waiting.getByRole('button', { name: `Reject table ${seat}'s order` }).click();
    const reject = till.getByRole('dialog');
    await reject.getByRole('radio', { name: 'Sold out tonight' }).click();
    await reject.getByRole('button', { name: 'Reject order' }).click();
    await expect(reject).toBeHidden();
    await expect(sent.filter({ hasText: 'Not accepted' })).toContainText('“Sold out tonight”', {
      timeout: 20_000,
    });
    expect(await billNow()).toMatchObject({ id: bill!.id, totalMinor: bill!.totalMinor });
    await till.close();

    // Renewed in HQ: the printed code shows the menu and takes nothing; the new one works.
    await card.getByRole('button', { name: `Renew the code of Table ${seat}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Renew code' }).click();
    await expect(card).toContainText('Renewed');
    const renewed = (await card.getByRole('link').getAttribute('href'))!;
    expect(renewed).not.toBe(address);
    await guest.goto(address);
    await expect(guest.getByRole('note')).toContainText('This code no longer takes orders');
    await expect(guest.getByTestId('menu-item').first()).toBeVisible();
    await expect(guest.getByRole('button', { name: /Send to the waiter/ })).toHaveCount(0);
    await guest.goto(renewed);
    await expect(guest.getByRole('note')).toContainText(`You are at Table ${seat}`);
    expect(csp).toEqual([]);

    await page.goto('/reports/operations/table-orders');
    const rows = page
      .getByRole('region', { name: 'Requests' })
      .getByRole('row')
      .filter({ hasText: `Table ${seat}` });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Rejected' })).toContainText('Marco Rossi');
    await expect(rows.filter({ hasText: 'Accepted' }).getByRole('link')).toHaveText(/^#\d+$/);
    if (process.env.SIDEBAR_SHOTS) {
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'report-table.png') });
      await page.goto('/qr-codes');
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'codes-table.png') });
    }

    await page.goto(`/locations/${venue}/storefront`);
    await setSwitch(page, 'Table orders', false);
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'switches.png') });
    await guest.goto(`${renewed}?off=1`);
    await expect(guest.getByRole('note')).toContainText('To order, ask your waiter.');
  } finally {
    // Left as it was: the bill paid, the table gone, the page unpublished with both switches off.
    await phone.close();
    await call('put', `/locations/${venue}/storefront/switches`, { tableOrders: false });
    await call('post', `/locations/${venue}/storefront/publish`, { published: false });
    const open = await billNow();
    if (open)
      await call('post', `/orders/${open.id}/payments`, {
        method: 'card',
        amountMinor: open.totalMinor,
        reference: 'E2E2',
      });
    await call('patch', `/tables/${tableId}`, { isActive: false });
  }
});
