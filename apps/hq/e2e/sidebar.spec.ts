import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { openPage } from './nav';
import { ownerUrl } from './purge';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`;
const PASSWORD = 'member-password-1';

/** Pictures of the sidebar for docs/design/08 sidebar: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (!dir) return;
  await page.mouse.move(900, 600); // no hover state in the picture
  await page.waitForTimeout(400); // nor a half-turned arrow
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function signIn(page: Page, email = OWNER.email, password = OWNER.password) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

const main = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const current = (page: Page) => main(page).locator('[aria-current="page"]');

/** As the schema owner, triggers off: rows the app may not write or remove (a silent device, a plan). */
async function asOwner<T>(work: (q: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl() });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('set local session_replication_role = replica');
    const out = await work(client);
    await client.query('commit');
    return out;
  } finally {
    await client.end();
  }
}

test('groups: one open at a time, three levels, the current page highlighted', async ({ page }) => {
  await signIn(page);
  const nav = main(page);
  // The stars beside the pages are buttons too: groups are the ones that expand.
  const group = (name: string) => nav.locator('button[aria-expanded]', { hasText: name });
  await expect(current(page)).toHaveText('Dashboard');

  await openPage(page, 'Finance', 'Journal', 'Books');
  await expect(page.getByRole('heading', { name: 'Journal', exact: true })).toBeVisible();
  await expect(current(page)).toHaveText('Journal');
  await shot(page, 'finance');

  // Another group of the module, then another module: each closes the one before.
  await group('Statements').click();
  await expect(nav.getByRole('link', { name: 'Balance sheet' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Journal' })).toHaveCount(0);
  await group('Reports').click();
  // Reports has a group called Finance too; the module comes after it.
  await expect(group('Finance')).toHaveCount(2);
  await expect(group('Finance').last()).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.locator('button[aria-expanded="true"]')).toHaveCount(1);
  await group('Reports').click();
  await expect(nav.locator('button[aria-expanded="true"]')).toHaveCount(0);

  // An address opened directly finds its place, a detail page its list.
  await page.goto('/purchasing/new');
  await expect(current(page)).toHaveText('Purchase orders');
  await page.goto('/finance'); // the old address still leads to the accounts
  await expect(current(page)).toHaveText('Chart of accounts');
});

test('find a page by another word for it, with the keyboard', async ({ page }) => {
  // The menu panel's box; a wide window has the top bar's search (`top-bar.spec.ts`).
  await page.setViewportSize({ width: 900, height: 800 });
  await signIn(page);
  const box = page.getByRole('searchbox', { name: 'Find a page' });
  const menu = page.getByRole('dialog', { name: 'Tably HQ' });
  const openMenu = async () => {
    await page.getByRole('button', { name: 'Open the menu' }).click();
    await expect(menu).toBeVisible({ timeout: 500 });
  };
  // It opens once the page is live.
  await expect(openMenu).toPass();
  await box.fill('zzz');
  await expect(main(page).getByText('No page matches.')).toBeVisible();
  await box.fill('tax');
  await expect(main(page).getByRole('link', { name: 'Sales tax' })).toContainText('Finance');
  await shot(page, 'search');
  await page.keyboard.press('ArrowDown');
  await expect(main(page).getByRole('link').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(box).toHaveValue('');
  await box.fill('schedule');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Rota' })).toBeVisible();
  await expect(menu).toHaveCount(0);
  await openMenu();
  await expect(box).toHaveValue('');
  await expect(current(page)).toHaveText('Rota');
});

test('starred pages stay on top, also after a new sign-in page load', async ({ page }) => {
  await signIn(page);
  const favourites = main(page).getByRole('group', { name: 'Starred pages' });
  await openPage(page, 'Staff', 'Timesheets');
  await expect(page.getByRole('heading', { name: 'Timesheets' })).toBeVisible();
  const star = main(page).getByRole('button', { name: 'Star Timesheets in the sidebar' });
  if ((await star.first().getAttribute('aria-pressed')) === 'true') await star.first().click();
  await expect(favourites.getByRole('link', { name: 'Timesheets' })).toHaveCount(0);
  await star.click();
  await expect(favourites.getByRole('link', { name: 'Timesheets' })).toBeVisible();
  await page.goto('/');
  await favourites.getByRole('link', { name: 'Timesheets' }).click();
  await expect(page).toHaveURL(/\/timesheets$/);
  await shot(page, 'favourites');
  await favourites.getByRole('button', { name: 'Star Timesheets in the sidebar' }).click();
  await expect(favourites).toHaveCount(0);
});

test('live counts, locks outside the plan, and the menu on a phone', async ({ page, request }) => {
  test.setTimeout(90_000);
  const login = await request.post(`${API}/api/v1/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const { locations } = await (await request.get(`${API}/api/v1/locations`, { headers })).json();
  const venue = locations.find((l: { name: string }) => l.name === 'Camden High St');
  const org = (await (await request.get(`${API}/api/v1/me`, { headers })).json()).organisation.id;
  const ids = {
    device: randomUUID(),
    relay: randomUUID(),
    item: randomUUID(),
    storefront: randomUUID(),
    supplier: randomUUID(),
    bill: randomUUID(),
  };
  const own = [org, venue.businessId, venue.id];
  const { rows: plan } = await asOwner((q) =>
    q.query('select plan_key from subscriptions where org_id = $1', [org]),
  );
  try {
    await signIn(page);
    // One location: it is selected already, and there is nothing to switch.
    if (locations.length > 1) {
      await page.getByRole('combobox', { name: 'Location' }).click();
      await page.getByRole('option', { name: 'Camden High St', exact: true }).click();
    }
    await expect(page.getByRole('combobox', { name: 'Location' })).toContainText('Camden High St');
    const before = (
      await (
        await request.get(`${API}/api/v1/me/nav-counts?locationId=${venue.id}`, { headers })
      ).json()
    ).lowStock as number;

    // While the page stays open: stock runs low, a guest orders, a tablet goes silent.
    await asOwner(async (q) => {
      await q.query(
        `insert into stock_items (id, org_id, business_id, name, category, base_unit, par_milli)
         values ($3, $1, $2, 'E2E sidebar flour', 'food', 'g', 5000)`,
        [org, venue.businessId, ids.item],
      );
      await q.query(
        `insert into stock_levels (org_id, business_id, location_id, stock_item_id, qty_milli, value_minor)
         values ($1, $2, $3, $4, 1000, 0)`,
        [...own, ids.item],
      );
      await q.query(
        `insert into devices (id, org_id, business_id, location_id, name, kind, token_hash, last_seen_at)
         values ($4, $1, $2, $3, 'E2E silent tablet', 'terminal', $5, now() - interval '1 hour')`,
        [...own, ids.device, randomUUID()],
      );
      await q.query(
        `insert into online_orders (org_id, business_id, location_id, storefront_id, idempotency_key, request_hash,
           status_token_hash, guest_name, guest_phone, pickup_at, lines, subtotal_minor, tax_minor, total_minor, expires_at)
         values ($1, $2, $3, $4, gen_random_uuid(), 'x', $5, 'Gia', '+15551234567', now() + interval '1 hour',
           '[]', 0, 0, 0, now() + interval '10 minutes')`,
        [...own, ids.storefront, randomUUID()],
      );
    });
    const nav = main(page);
    // Closed groups carry their sum, so nothing hides; the next poll brings it (no reload).
    await expect(nav.getByRole('button', { name: /^Devices \d+ to look at$/ })).toBeVisible({
      timeout: 25_000,
    });
    await expect(nav.getByRole('link', { name: /^Online orders 1 to review$/ })).toBeVisible();
    await nav.locator('button[aria-expanded]', { hasText: 'Inventory' }).click();
    await expect(nav.getByRole('link', { name: `Stock items ${before + 1} low` })).toBeVisible();
    await shot(page, 'counts');
    await nav.locator('button[aria-expanded]', { hasText: 'Devices' }).click();
    await expect(nav.getByRole('link', { name: /^Devices \d+ offline$/ })).toBeVisible();

    // The same on a phone: behind the menu button, closed again by going to a page.
    await page.setViewportSize({ width: 390, height: 780 });
    await expect(nav).toBeHidden();
    await page.getByRole('button', { name: 'Open the menu' }).click();
    const menu = page.getByRole('dialog', { name: 'Tably HQ' });
    await expect(menu.getByRole('link', { name: /^Online orders/ })).toBeVisible();
    await expect(menu).toBeFocused(); // not the search box: a phone would open its keyboard
    await shot(page, 'mobile');
    await menu.locator('button[aria-expanded]', { hasText: 'Inventory' }).click();
    await menu.getByRole('link', { name: 'Counts' }).click();
    await expect(page.getByRole('heading', { name: 'Counts' })).toBeVisible();
    await expect(menu).toHaveCount(0);
    await shot(page, 'mobile-page');
    await page.setViewportSize({ width: 1280, height: 720 });

    // A Relay joins the venue: the silent tablet talks to it now, so Devices no longer calls it offline.
    const tablet = page.getByRole('row').filter({ hasText: 'E2E silent tablet' });
    await page.goto('/devices');
    await expect(tablet).toContainText('Offline');
    await asOwner((q) =>
      q.query(
        `insert into devices (id, org_id, business_id, location_id, name, kind, token_hash, last_seen_at, public_key)
         values ($4, $1, $2, $3, 'E2E office PC', 'relay', $5, now(), 'e2e')`,
        [...own, ids.relay, randomUUID()],
      ),
    );
    await page.goto('/devices');
    await expect(tablet).toContainText('On the Relay');
    await expect(tablet).not.toContainText('Offline');
    await expect(page.getByRole('row').filter({ hasText: 'E2E office PC' })).toContainText(
      'Online',
    );
    await shot(page, 'devices-relay');
    await asOwner((q) => q.query('delete from devices where id = $1', [ids.relay]));

    // On Core, what Pro adds is locked. Stock is there from before: open to view, and a change is refused.
    await asOwner((q) =>
      q.query(`update subscriptions set plan_key = 'core' where org_id = $1`, [org]),
    );
    await page.goto('/');
    await nav.locator('button[aria-expanded]', { hasText: 'Inventory' }).click();
    await nav.getByRole('link', { name: 'Stock items Not in your plan' }).click();
    await expect(page.getByRole('heading', { name: 'Stock items' })).toBeVisible();
    const content = page.getByRole('main');
    await expect(content.getByText('is not in the Core plan')).toBeVisible();
    await expect(content.getByText('E2E sidebar flour')).toBeVisible();
    await shot(page, 'locked');
    await content.getByRole('button', { name: 'New stock item' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#item-name').fill('E2E refused item');
    await dialog.getByRole('button', { name: /^(Add|Create|Save)/ }).click();
    await expect(dialog.getByRole('alert')).toContainText('is not in the Core plan');
    await page.keyboard.press('Escape');

    // A bill from before can still be paid, but no new one or credit note is offered.
    await asOwner(async (q) => {
      await q.query(
        `insert into suppliers (id, org_id, business_id, name, expense_only)
         values ($3, $1, $2, 'E2E sidebar supplier', true)`,
        [org, venue.businessId, ids.supplier],
      );
      await q.query(
        `insert into supplier_bills (id, org_id, business_id, location_id, supplier_id, kind, description, bill_date,
           due_date, total_minor)
         values ($4, $1, $2, $3, $5, 'expense', 'Cleaning', current_date, current_date, 4500)`,
        [...own, ids.bill, ids.supplier],
      );
    });
    await page.goto('/purchasing/bills');
    await expect(content.getByText('record payments on supplier bills')).toBeVisible();
    const bill = page.getByRole('row').filter({ hasText: 'E2E sidebar supplier' });
    await expect(bill.getByRole('button', { name: 'Pay' })).toBeVisible();
    await expect(content.getByRole('button', { name: 'Credit note' })).toHaveCount(0);
    await expect(content.getByRole('link', { name: 'New bill' })).toHaveCount(0);

    // Nothing there from before: the upgrade page, with the sidebar around it, on every page of the feature.
    const { rows: kept } = await asOwner((q) =>
      q.query('select id from storefronts where org_id = $1', [org]),
    );
    if (kept.length === 0)
      for (const path of ['/online-orders', `/locations/${venue.id}/storefront`]) {
        const res = await page.goto(path);
        expect(res?.status(), path).toBe(403);
        await expect(
          content.getByRole('heading', {
            name: 'Online storefront (pickup) is not in the Core plan',
          }),
        ).toBeVisible();
        await expect(nav).toBeVisible();
        await shot(page, 'upgrade');
      }
    await page.goto('/settings/plan');
    await expect(page.getByRole('heading', { name: 'Plan & billing' })).toBeVisible();
  } finally {
    await asOwner(async (q) => {
      await q.query('update subscriptions set plan_key = $2 where org_id = $1', [
        org,
        plan[0].plan_key,
      ]);
      await q.query('delete from supplier_bills where id = $1', [ids.bill]);
      await q.query('delete from suppliers where id = $1', [ids.supplier]);
      await q.query('delete from stock_levels where stock_item_id = $1', [ids.item]);
      await q.query('delete from stock_items where id = $1', [ids.item]);
      await q.query('delete from devices where id = any($1)', [[ids.device, ids.relay]]);
      await q.query('delete from online_orders where storefront_id = $1', [ids.storefront]);
    });
  }
});

test('a role sees only its pages, and typing the address of another is refused', async ({
  page,
  request,
}) => {
  const login = await request.post(`${API}/api/v1/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const email = `e2e-waiter-${Date.now().toString(36)}@harbour.test`;
  const made = await request.post(`${API}/api/v1/staff`, {
    headers,
    data: { displayName: 'E2E Waiter', roleKey: 'staff', email, password: PASSWORD },
  });
  expect(made.status(), await made.text()).toBe(201);

  await signIn(page, email, PASSWORD);
  const nav = main(page);
  // One page left in Staff: shown as the page itself.
  await expect(nav.getByRole('link')).toHaveText([
    'Dashboard',
    'Notifications',
    'Live floor',
    'Online orders',
    'Leave',
  ]);
  await nav.getByRole('button', { name: 'Settings' }).click();
  await expect(nav.getByRole('link')).toHaveText(['Leave', 'Plan & billing', 'Your profile']);
  await expect(nav.getByRole('button', { name: 'Finance' })).toHaveCount(0);
  await shot(page, 'staff-role');
  for (const path of [
    '/settings',
    '/locations',
    '/menu',
    '/menu/bulk',
    '/menu/availability',
    '/tables',
    '/finance/journal',
    '/staff',
    '/devices',
  ]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(403);
    await expect(page.getByRole('heading', { name: 'Not allowed' })).toBeVisible();
  }
  await page.goto('/leave');
  await expect(page.getByRole('heading', { name: 'Leave', exact: true }).first()).toBeVisible();
});

test('Reports shows a manager the debts but not the books, and the owner all of them', async ({
  page,
  request,
  browser,
}) => {
  const login = await request.post(`${API}/api/v1/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const email = `e2e-manager-${Date.now().toString(36)}@harbour.test`;
  const made = await request.post(`${API}/api/v1/staff`, {
    headers,
    data: { displayName: 'E2E Manager', roleKey: 'manager', email, password: PASSWORD },
  });
  expect(made.status(), await made.text()).toBe(201);

  await signIn(page, email, PASSWORD);
  await page.goto('/reports');
  await expect(page.getByRole('region', { name: 'Sales', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Inventory' })).toBeVisible();
  const finance = page.getByRole('region', { name: 'Finance' });
  await expect(finance.getByRole('link')).toHaveCount(2);
  await expect(finance.getByRole('link', { name: 'Customer ledger' })).toBeVisible();
  await expect(finance.getByRole('link', { name: 'Supplier bills by age' })).toBeVisible();
  await expect(page.getByRole('main').getByText('Profit & loss')).toHaveCount(0);
  await expect(page.getByRole('main').getByText('Balance sheet')).toHaveCount(0);

  const owner = await (await browser.newContext()).newPage();
  await signIn(owner);
  await owner.goto('/reports');
  await expect(owner.getByRole('region', { name: 'Finance' })).toContainText('Profit & loss');
  await owner.context().close();
});
