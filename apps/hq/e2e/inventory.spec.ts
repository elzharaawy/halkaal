import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { purgeCatalogue, purgeLocations, purgeMethodChanges } from './purge';
import { openPage } from './nav';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`;
const unique = (prefix: string) => `${prefix} ${Date.now().toString(36)}`;

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

test('catalogue: add a stock item, buy it from a new supplier (removed afterwards)', async ({
  page,
}) => {
  const item = unique('E2E Flour');
  const supplier = unique('E2E Mill');
  const category = unique('E2E Dry goods');
  try {
    await signIn(page);
    await openPage(page, 'Inventory', 'Stock items');
    await expect(page.getByRole('heading', { name: 'Stock items' })).toBeVisible();

    // a new item with its first purchase unit; the reorder level is typed in kilograms
    await page.getByRole('button', { name: 'New stock item' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#item-name').fill(item);
    await dialog.locator('#item-par').fill('5 kg');
    await dialog.locator('#unit-name').fill('Bag 25 kg');
    await dialog.locator('#unit-size').fill('25 kg');
    await expect(dialog.getByLabel('Inventory account')).toHaveValue('1200 - Inventory - food');
    await dialog.locator('#item-category').click();
    await page.getByRole('option', { name: 'New category…' }).click();
    await dialog.getByLabel('New category').fill(category);
    // 30 kg on the shelf at $1.20 a kilogram, more than the 20 kg there should be
    await dialog.locator('#item-max').fill('20');
    await dialog.locator('#item-opening-qty').fill('30');
    await dialog.locator('#item-opening-cost').fill('1.20');
    await dialog.getByRole('button', { name: 'Create item' }).click();
    const row = page.getByRole('row', { name: new RegExp(item) });
    await expect(row).toContainText('Bag 25 kg');
    await expect(row).toContainText('5.0 kg');
    await expect(row).toContainText(category);
    await expect(row).toContainText('$36.00');
    await expect(row).toContainText('Over maximum');

    // its page: add a second unit, written in pounds
    await row.getByRole('link', { name: item }).click();
    await expect(page.getByText('How it is bought')).toBeVisible();
    await page.locator('#unit-name').fill('Sack 50 lb');
    await page.locator('#unit-size').fill('50 lb');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Sack 50 lb', exact: true })).toBeVisible();
    await expect(page.getByRole('row', { name: /Sack 50 lb/ })).toContainText('22.68 kg');

    // a supplier that sells it
    await openPage(page, 'Purchasing', 'Purchase orders');
    await page.getByRole('main').getByRole('link', { name: 'Suppliers' }).click();
    await expect(page).toHaveURL(/\/purchasing\/suppliers/);
    await page.getByRole('button', { name: 'New supplier' }).click();
    await page.getByRole('dialog').getByLabel('Name').fill(supplier);
    await page.getByRole('dialog').getByLabel('Pay within (days)').fill('30');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('main').getByRole('link', { name: supplier }).click();
    await expect(page.getByText('Net 30 days')).toBeVisible();

    await page.getByRole('combobox', { name: 'Sells' }).click();
    await page.getByRole('option', { name: item }).click();
    await page.locator('#add-price').fill('38');
    await page.getByRole('button', { name: `Add to ${supplier}` }).click();
    await expect(page.getByRole('row', { name: new RegExp(item) })).toContainText('Bag 25 kg');
    await expect(page.getByLabel('Price', { exact: true })).toHaveValue('38.00');

    // and the item's page lists the supplier with the price
    await page.goto('/inventory');
    await page.getByRole('main').getByRole('link', { name: item }).click();
    await expect(page.getByRole('main').getByRole('link', { name: supplier })).toBeVisible();
    await expect(page.getByRole('cell', { name: '$38.00' })).toBeVisible();
  } finally {
    await purgeCatalogue({ items: [item], suppliers: [supplier], categories: [category] });
  }
});

test('categories: add, rename, move the items to another, archive, with a history', async ({
  page,
}) => {
  const item = unique('E2E Rice');
  const [first, second, renamed] = [unique('E2E Dry'), unique('E2E Pantry'), unique('E2E Larder')];
  try {
    await signIn(page);
    await openPage(page, 'Inventory', 'Categories');
    for (const name of [first, second]) {
      await page.getByRole('button', { name: 'New category' }).click();
      await page.getByRole('dialog').getByLabel('Name').fill(name);
      await page.getByRole('dialog').getByRole('button', { name: 'Add category' }).click();
      await expect(page.getByRole('row', { name: new RegExp(name) })).toBeVisible();
    }

    // an item in the first, with $12.00 of stock
    await page.getByRole('main').getByRole('link', { name: 'Stock items' }).click();
    await page.getByRole('button', { name: 'New stock item' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#item-name').fill(item);
    await dialog.locator('#item-category').click();
    await page.getByRole('option', { name: first }).click();
    await dialog.locator('#item-opening-qty').fill('10');
    await dialog.locator('#item-opening-cost').fill('1.20');
    await dialog.getByRole('button', { name: 'Create item' }).click();
    await expect(page.getByRole('row', { name: new RegExp(item) })).toContainText(first);
    await page.getByLabel('Category', { exact: true }).selectOption({ label: second });
    await expect(page.getByRole('row', { name: new RegExp(item) })).toHaveCount(0);

    await page.getByRole('main').getByRole('link', { name: 'Categories' }).click();
    const row = page.getByRole('row', { name: new RegExp(first) });
    await expect(row).toContainText('$12.00');
    await expect(page.getByText(/The categories add up to the stock value/)).toBeVisible();

    // a name in use is refused, another one is saved
    await page.getByRole('button', { name: `Change ${second}` }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByRole('dialog').getByLabel('Name').fill(first.toUpperCase());
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toContainText('There is already a category called');
    await page.getByRole('dialog').getByLabel('Name').fill(renamed);
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${second} renamed to ${renamed}`)).toBeVisible();

    // archiving one with an item in it moves the item first
    await page.getByRole('button', { name: `Change ${first}` }).click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    await expect(page.getByRole('dialog')).toContainText('1 item is in this category.');
    await page.getByLabel('Move the 1 item to').selectOption({ label: renamed });
    await page.getByRole('button', { name: 'Move items and archive' }).click();
    await expect(page.getByText(`1 item moved from ${first} to ${renamed}`)).toBeVisible();
    await expect(page.getByText(`${first} archived`)).toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(first) })).toHaveCount(0);
    await expect(page.getByRole('row', { name: new RegExp(renamed) })).toContainText('$12.00');
  } finally {
    await purgeCatalogue({ items: [item], categories: [first, second, renamed] });
  }
});

/** An owner session on the API, for setting up what a test needs. */
async function ownerApi() {
  const login = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: OWNER.email, password: OWNER.password }),
  });
  const { accessToken } = (await login.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const { locations } = (await (await fetch(`${API}/api/v1/locations`, { headers })).json()) as {
    locations: { businessId: string }[];
  };
  return { headers, businessId: locations[0]!.businessId };
}

// A first count can be posted once per location, so this test makes a location of its own; it is removed again
// afterwards with its opening stock and journal entry (e2e/purge.ts).
test('opening stock: count every item with its cost, post it, see it on the stock list', async ({
  page,
}) => {
  const name = unique('E2E Count');
  const { headers, businessId } = await ownerApi();
  const created = await fetch(`${API}/api/v1/locations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ businessId, name, timezone: 'America/New_York' }),
  });
  expect(created.status).toBe(201);
  const locationId = ((await created.json()) as { id: string }).id;
  const shelfItem = unique('E2E Pepper');
  const madeItem = await fetch(`${API}/api/v1/businesses/${businessId}/stock-items`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: shelfItem, category: 'food', baseUnit: 'g', area: 'E2E Shelf' }),
  });
  expect(madeItem.status).toBe(201);
  try {
    await signIn(page);
    await page.getByRole('combobox', { name: 'Location' }).click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name, exact: true }).click(),
    ]);
    await openPage(page, 'Inventory', 'Stock items');
    await page.getByRole('main').getByRole('link', { name: 'Counts' }).click();
    await expect(page.getByText('No counts yet')).toBeVisible();
    await page.getByRole('button', { name: 'Start opening stock count' }).click();
    await expect(page.getByRole('heading', { name: 'Opening stock' })).toBeVisible();

    // the count sheet is grouped by storage area: the new item has one, the others none
    await page.getByRole('button', { name: /^E2E Shelf/ }).click();
    await expect(page.getByRole('row', { name: new RegExp(shelfItem) })).toContainText('E2E Shelf');
    await expect(page.getByLabel(/^Counted /)).toHaveCount(1);
    await page.getByRole('button', { name: /^No area/ }).click();
    expect(await page.getByLabel(/^Counted /).count()).toBeGreaterThan(5);
    await page.getByRole('button', { name: /^All/ }).click();

    // nothing can be posted until every item is counted
    const post = page.getByRole('button', { name: 'Post opening stock' });
    await expect(post).toBeDisabled();

    // the first item has 1.8 kg that cost $18.40 a kilogram; everything else is zero
    const counted = page.getByLabel(/^Counted /);
    const n = await counted.count();
    expect(n).toBeGreaterThan(5);
    const firstLabel = (await counted.first().getAttribute('aria-label'))!.replace('Counted ', '');
    for (let i = 1; i < n; i++) await counted.nth(i).fill('0');
    await counted.first().fill('1.8 kg');
    await expect(page.getByText('Needs cost')).toBeVisible();
    await expect(post).toBeDisabled();
    await page
      .getByLabel(/^Cost per .* of /)
      .first()
      .fill('18.40');
    await expect(page.getByRole('cell', { name: '$33.12' })).toBeVisible();
    await expect(page.getByText('Opening stock so far')).toBeVisible();
    await expect(post).toBeEnabled();

    // a draft survives a reload
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Draft saved')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(`Counted ${firstLabel}`)).toHaveValue('1.8 kg');
    await expect(page.getByLabel(/^Cost per .* of /).first()).toHaveValue('18.40');

    await page.getByRole('button', { name: 'Post opening stock' }).click();
    await expect(page.getByText('Opening stock posted')).toBeVisible();
    await expect(page.getByText(/of opening stock is in the books/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Post opening stock' })).toHaveCount(0);

    // the stock list shows it, and the item's page has the movement
    await page.getByRole('main').getByRole('link', { name: 'Stock items' }).click();
    const row = page.getByRole('row', { name: new RegExp(firstLabel) });
    await expect(row).toContainText('1.8 kg');
    await expect(row).toContainText('$18.40');
    await expect(row).toContainText('$33.12');
    await row.getByRole('link', { name: firstLabel }).click();
    await expect(page.getByRole('cell', { name: 'Opening stock' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '+$33.12' })).toBeVisible();

    // the same location cannot be opened twice
    await page.goto('/inventory/counts');
    await expect(page.getByRole('button', { name: /opening stock count/ })).toHaveCount(0);

    // inventory is live: nothing sold yet, so nothing needs attention
    await page.getByRole('main').getByRole('link', { name: 'Needs attention' }).click();
    await expect(page.getByText('Every item sold has a recipe.')).toBeVisible();
    await expect(page.getByText('Nothing failed.')).toBeVisible();
    await expect(page.getByText('Nothing is below zero.')).toBeVisible();

    // waste: half a kilo of the counted item spoiled costs 0.5 / 1.8 of $33.12 = $9.20
    await page.getByRole('main').getByRole('link', { name: 'Waste' }).click();
    await expect(page.getByText('No waste logged in the last 30 days.')).toBeVisible();
    await page.getByRole('button', { name: 'Log waste' }).click();
    const dialog = page.getByRole('dialog', { name: 'Log waste' });
    await dialog.getByRole('combobox').fill(firstLabel);
    await dialog.getByRole('option', { name: firstLabel, exact: true }).click();
    await dialog.getByLabel('Quantity').fill('0.5');
    await expect(dialog.getByText('$9.20 at average cost')).toBeVisible();
    await dialog.getByText('Spoiled', { exact: true }).click();
    await dialog.getByLabel('Note (optional)').fill('Left out overnight');
    await expect(dialog.getByText(/Posts: Waste and spoilage \+\$9\.20/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Log waste' }).click();
    await expect(dialog).toBeHidden();
    const wasted = page.getByRole('row', { name: new RegExp(firstLabel) });
    await expect(wasted).toContainText('500 g');
    await expect(wasted).toContainText('$9.20');
    await expect(wasted).toContainText('Spoiled');
    await expect(wasted).toContainText('Left out overnight');
    await expect(page.getByText(/\$9\.20 at average cost\./)).toBeVisible();

    // regular count (blind): 1.3 kg are expected, 1.2 kg are on the shelf; the rest counts as zero.
    // 100 g short at $23.92 / 1.3 kg = $1.84, under the tolerance, so no manager is needed.
    await page.getByRole('main').getByRole('link', { name: 'Counts' }).click();
    await page.getByRole('button', { name: 'Start count' }).click();
    await page.getByRole('button', { name: 'Start counting' }).click();
    await expect(page.getByText(/What the system expects is hidden/)).toBeVisible();
    await expect(page.getByText('1.3 kg')).toHaveCount(0);
    await page.getByRole('row', { name: new RegExp(firstLabel) }).click();
    await page.getByLabel(`Counted ${firstLabel}`).fill('1.2');
    await page.getByText(/^Count the \d+ blank as zero$/).click();
    await page.getByRole('button', { name: 'Submit count' }).click();
    await expect(page.getByRole('button', { name: 'Post count' })).toBeVisible();
    const diff = page.getByRole('row', { name: new RegExp(firstLabel) });
    await expect(diff).toContainText('1.3 kg');
    await expect(diff).toContainText('1.2 kg');
    await expect(diff).toContainText('−100 g');
    await expect(diff).toContainText('−$1.84');
    await page.getByRole('button', { name: 'Post count' }).click();
    await expect(page.getByText(/Posted.* on .* by /).first()).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Stock items' }).click();
    const after = page.getByRole('row', { name: new RegExp(firstLabel) });
    await expect(after).toContainText('1.2 kg');
    await expect(after).toContainText('$22.08');

    // the dashboard says the same as the list
    await openPage(page, 'Inventory', 'Dashboard');
    await expect(page.getByRole('heading', { name: 'Inventory dashboard' })).toBeVisible();
    await expect(page.getByText('$22.08', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('1 item in stock')).toBeVisible();
    await expect(page.getByText('No order is waiting for a delivery.')).toBeVisible();
    await expect(page.getByText('Every bill is paid.')).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'All stock items' }).click();
    await expect(after).toContainText('$22.08');

    // reports: nothing sold, so the theoretical cost is zero and the $9.20 waste plus the $1.84 count loss are actual
    await openPage(page, 'Reports', 'Reports'); // the reports hub (phase 5)
    await page
      .getByRole('main')
      .getByRole('link', { name: /^Theoretical vs actual/ })
      .click();
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Theoretical vs actual' }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('Theoretical cost of sales')).toBeVisible();
    await expect(page.getByText('$11.04', { exact: true })).toBeVisible();
    await expect(page.getByText('−$11.04', { exact: true }).first()).toBeVisible();
    const used = page.getByRole('row', { name: new RegExp(firstLabel) });
    await expect(used).toContainText('600 g');
    await expect(used).toContainText('−$11.04');
    await expect(page.getByText('Total waste')).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Stock value' }).click();
    // by category first: nothing here has one, so it is all under "No category"; then item by item
    await expect(page.getByRole('row', { name: /^No category/ })).toContainText('$22.08');
    await page.getByRole('button', { name: 'By item' }).click();
    await expect(page.getByRole('row', { name: new RegExp(firstLabel) })).toContainText('$22.08');
    const csv = await page.request.get('/reports/inventory/export?tab=value&range=7d');
    expect(csv.headers()['content-type']).toContain('text/csv');
    expect(await csv.text()).toContain(`${firstLabel},`);
    // the reconciliation line (Check now writes a business-wide record, so the test leaves it alone)
    await expect(
      page.getByText(/Stock (and sales match the books|has not been checked)/),
    ).toBeVisible();
  } finally {
    await purgeLocations([locationId]);
    await purgeCatalogue({ items: [shelfItem] });
  }
});

test("daily closing: a kitchen's count started, cancelled, counted, checked and posted", async ({
  page,
}) => {
  const name = unique('E2E Closing');
  const item = unique('E2E Capers');
  const { headers, businessId } = await ownerApi();
  const call = async <T>(method: string, path: string, body?: object) => {
    const r = await fetch(`${API}/api/v1${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
    return (await r.json()) as T;
  };
  const { id: locationId } = await call<{ id: string }>('POST', '/locations', {
    businessId,
    name,
    timezone: 'America/New_York',
  });
  try {
    const { id: itemId } = await call<{ id: string }>(
      'POST',
      `/businesses/${businessId}/stock-items`,
      { name: item, category: 'food', baseUnit: 'g' },
    );
    // the opening count: 10 kg of it for $50.00, none of anything else
    const count = await call<{ id: string }>('POST', `/locations/${locationId}/stock-counts`, {
      kind: 'first',
    });
    const { items } = await call<{ items: { id: string; isActive: boolean }[] }>(
      'GET',
      `/businesses/${businessId}/stock-items`,
    );
    await call('PUT', `/stock-counts/${count.id}/lines`, {
      lines: items
        .filter((i) => i.isActive)
        .map((i) => ({
          stockItemId: i.id,
          countedMilli: i.id === itemId ? 10_000_000 : 0,
          valueMinor: i.id === itemId ? 5_000 : 0,
        })),
    });
    await call('POST', `/stock-counts/${count.id}/post`, {});

    // 2 kg of it in a kitchen
    const { places } = await call<{ places: { id: string; name: string }[] }>(
      'POST',
      `/locations/${locationId}/storage-places`,
      { name: 'Hot kitchen', kind: 'kitchen' },
    );
    const placeId = (n: string) => places.find((p) => p.name === n)!.id;
    await call('POST', `/locations/${locationId}/place-moves`, {
      id: crypto.randomUUID(),
      fromPlaceId: placeId('Main store'),
      toPlaceId: placeId('Hot kitchen'),
      lines: [{ stockItemId: itemId, qtyMilli: 2_000_000 }],
    });

    await signIn(page);
    await page.getByRole('combobox', { name: 'Location' }).click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name, exact: true }).click(),
    ]);
    // the day's closing of the kitchen: one started by mistake is cancelled, the next is counted, checked and posted
    await openPage(page, 'Inventory', 'Daily closing');
    const day = page.getByRole('table', { name: 'Places' });
    const closing = day.getByRole('row', { name: /^Hot kitchen/ });
    await expect(closing).toContainText('Not counted');
    await closing.getByRole('button', { name: 'Start closing Hot kitchen' }).click();
    await expect(page.getByText(/^Closing of .*, Hot kitchen$/)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel this count' }).click();
    await page.getByRole('button', { name: 'Cancel the count' }).click();
    await expect(closing).toContainText('Not counted');
    await closing.getByRole('button', { name: 'Start closing Hot kitchen' }).click();
    await expect(page.getByText(/What the system expects is hidden/)).toBeVisible();
    await page.getByLabel(`Counted ${item}`).fill('1.9');
    await page.getByRole('button', { name: 'Submit count' }).click();
    const short = page.getByRole('row', { name: new RegExp(item) });
    await expect(short).toContainText('2.0 kg');
    await expect(short).toContainText('−$0.50');
    await page.getByRole('button', { name: 'Post closing' }).click();
    await expect(page.getByText(/^Posted on /)).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Daily closing' }).first().click();
    await expect(closing).toContainText('Posted');
    await expect(closing).toContainText('−$0.50');
  } finally {
    await purgeLocations([locationId]);
    await purgeCatalogue({ items: [item] });
  }
});

// Orders, receiving and bills at a location of the test's own, removed again afterwards with its stock and books.
test('inventory method: what each does, a change chosen, what it waits for, called off', async ({
  page,
}) => {
  const since = new Date(Date.now() - 1000);
  try {
    await signIn(page);
    await openPage(page, 'Settings', 'Inventory method');
    const methods = page.getByRole('list', { name: 'Methods' });
    await expect(methods.locator('[aria-current]')).toContainText('Recipe');

    await page.getByRole('button', { name: 'Change the method' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('New method').selectOption({ label: 'Audit' });
    await expect(dialog).toContainText('food cost is booked with each full count');
    await dialog.getByRole('button', { name: /^Change on / }).click();
    await expect(dialog).toBeHidden();

    // nothing changes before every place is counted; HQ says what is missing
    await expect(page.getByText(/Change under way: Recipe → Audit/)).toBeVisible();
    await expect(page.getByRole('table', { name: 'Venues' })).toContainText(
      /The day is not over|No venue keeps stock yet/,
    );
    await expect(methods.locator('[aria-current]')).toContainText('Recipe');
    await expect(page.getByRole('button', { name: 'Change the method' })).toBeHidden();
    await page.getByRole('button', { name: 'Call it off' }).click();

    const last = page.getByRole('table', { name: 'History' }).getByRole('row').nth(1);
    await expect(last).toContainText('Recipe → Audit');
    await expect(last).toContainText('Called off');
    await expect(last).toContainText('Olivia Harbour');
    await expect(page.getByRole('button', { name: 'Change the method' })).toBeVisible();
  } finally {
    await purgeMethodChanges('Olivia Harbour', since);
  }
});

test('places: a kitchen, the station that takes from it, stock moved there and wasted there', async ({
  page,
}) => {
  const name = unique('E2E Places');
  const item = unique('E2E Saffron');
  const { headers, businessId } = await ownerApi();
  const call = async <T>(method: string, path: string, body?: object) => {
    const r = await fetch(`${API}/api/v1${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
    return (await r.json()) as T;
  };
  const { id: locationId } = await call<{ id: string }>('POST', '/locations', {
    businessId,
    name,
    timezone: 'America/New_York',
  });
  try {
    const { id: itemId } = await call<{ id: string }>(
      'POST',
      `/businesses/${businessId}/stock-items`,
      { name: item, category: 'food', baseUnit: 'g' },
    );
    // the opening count: 10 kg of it for $50.00, none of anything else
    const count = await call<{ id: string }>('POST', `/locations/${locationId}/stock-counts`, {
      kind: 'first',
    });
    const { items } = await call<{ items: { id: string; isActive: boolean }[] }>(
      'GET',
      `/businesses/${businessId}/stock-items`,
    );
    await call('PUT', `/stock-counts/${count.id}/lines`, {
      lines: items
        .filter((i) => i.isActive)
        .map((i) => ({
          stockItemId: i.id,
          countedMilli: i.id === itemId ? 10_000_000 : 0,
          valueMinor: i.id === itemId ? 5_000 : 0,
        })),
    });
    await call('POST', `/stock-counts/${count.id}/post`, {});

    await signIn(page);
    await page.getByRole('combobox', { name: 'Location' }).click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name, exact: true }).click(),
    ]);
    await openPage(page, 'Inventory', 'Places');
    const places = page.getByRole('table', { name: 'Storage places' });
    await expect(places.getByRole('row', { name: /^Main store/ })).toContainText('$50.00');
    await expect(page.getByRole('button', { name: 'Move stock' })).toHaveCount(0); // nowhere to move it

    await page.getByRole('button', { name: 'New place' }).click();
    await page.getByRole('dialog').getByLabel('Name').fill('Hot kitchen');
    await page.getByRole('dialog').getByRole('button', { name: 'Add place' }).click();
    const kitchen = places.getByRole('row', { name: /^Hot kitchen/ });
    await expect(kitchen).toContainText('$0.00');

    // a station takes from it
    const station = page.getByRole('table', { name: 'Stations' }).getByRole('combobox').first();
    await station.selectOption({ label: 'Hot kitchen' });
    await expect(kitchen).toContainText('Station: ');
    await expect(
      page.getByText(/ takes from Hot kitchen \(before: the usual place\)/),
    ).toBeVisible();

    // 2.5 kg carried over: more than is there is refused before it is sent
    await page.getByRole('button', { name: 'Move stock' }).click();
    const move = page.getByRole('dialog', { name: 'Move stock' });
    await expect(move.getByLabel('From')).toHaveValue(/.+/);
    await move.getByLabel('Add a stock item').fill(item);
    await move.getByRole('option', { name: item, exact: true }).click();
    await move.getByLabel(`Quantity of ${item}`).fill('11');
    await expect(move.getByText('Only 10.0 kg in Main store')).toBeVisible();
    await expect(move.getByRole('button', { name: 'Move 1 item' })).toBeDisabled();
    await move.getByLabel(`Quantity of ${item}`).fill('2.5');
    await move.getByRole('button', { name: 'Move 1 item' }).click();
    await expect(move).toBeHidden();
    await expect(kitchen).toContainText('$12.50');
    await expect(places.getByRole('row', { name: /^Main store/ })).toContainText('$37.50');
    await expect(places.getByRole('row', { name: /^Total/ })).toContainText('$50.00');

    // half a kilo spoils in the kitchen
    await page.getByRole('main').getByRole('link', { name: 'Waste' }).click();
    await page.getByRole('button', { name: 'Log waste' }).click();
    const waste = page.getByRole('dialog', { name: 'Log waste' });
    await waste.getByRole('combobox', { name: 'Stock item' }).fill(item);
    await waste.getByRole('option', { name: item, exact: true }).click();
    await waste.getByLabel('Quantity').fill('0.5');
    await waste.getByLabel('Taken from').selectOption({ label: 'Hot kitchen' });
    await waste.getByText('Spoiled', { exact: true }).click();
    await waste.getByRole('button', { name: 'Log waste' }).click();
    await expect(waste).toBeHidden();

    // the item's page: both places, one venue
    await page.goto(`/inventory/${itemId}`);
    const where = page.getByRole('table', { name: 'Where it is' });
    await expect(where.getByRole('row', { name: /^Hot kitchen/ })).toContainText('2.0 kg');
    await expect(where.getByRole('row', { name: /^Main store/ })).toContainText('7.5 kg');
    await expect(where.getByRole('row', { name: /^Total/ })).toContainText('9.5 kg');
    await expect(where.getByRole('row', { name: /^Total/ })).toContainText('$47.50');

    // a place that holds stock is not archived
    await openPage(page, 'Inventory', 'Places');
    await page.getByRole('button', { name: 'Change Hot kitchen' }).click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    // the kitchen is counted by itself, blind: 1.9 kg of the 2 kg
    await page.getByRole('main').getByRole('link', { name: 'Counts' }).click();
    await page.getByRole('button', { name: 'Start count' }).click();
    await page.getByRole('dialog').getByLabel('Place').selectOption({ label: 'Hot kitchen' });
    await page.getByRole('button', { name: 'Start counting' }).click();
    await expect(page.getByText(/^Count of .*, Hot kitchen$/)).toBeVisible();
    await page.getByRole('row', { name: new RegExp(item) }).click();
    await page.getByLabel(`Counted ${item}`).fill('1.9');
    await page.getByRole('button', { name: 'Submit count' }).click();
    const diff = page.getByRole('row', { name: new RegExp(item) });
    await expect(diff).toContainText('2.0 kg');
    await expect(diff).toContainText('−100 g');
    await page.getByRole('button', { name: 'Post count' }).click();
    await expect(page.getByText(/Posted.* on .* by /).first()).toBeVisible();
    await page.goto(`/inventory/${itemId}`);
    await expect(where.getByRole('row', { name: /^Hot kitchen/ })).toContainText('1.9 kg');
    await expect(where.getByRole('row', { name: /^Main store/ })).toContainText('7.5 kg');
  } finally {
    await purgeLocations([locationId]);
    await purgeCatalogue({ items: [item] });
  }
});

test('purchasing: order, receive with a price jump and tax, then pay the bill', async ({
  page,
}) => {
  const name = unique('E2E Buy');
  const item = unique('E2E Semolina');
  const supplier = unique('E2E Granary');
  const { headers, businessId } = await ownerApi();
  let locationId: string | null = null;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${API}/api/v1${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(201);
    return (await res.json()) as { id: string; units: { id: string }[] };
  };
  try {
    locationId = (await post('/locations', { businessId, name, timezone: 'America/New_York' })).id;
    const stock = await post(`/businesses/${businessId}/stock-items`, {
      name: item,
      category: 'food',
      baseUnit: 'g',
      units: [{ name: 'Sack 25 kg', factorMilli: 25_000_000, isDefault: true }],
    });
    const seller = await post(`/businesses/${businessId}/suppliers`, {
      name: supplier,
      paymentTermsDays: 14,
    });
    await post(`/suppliers/${seller.id}/items`, {
      stockItemId: stock.id,
      unitId: stock.units[0]!.id,
      priceMinor: 3800,
    });

    await signIn(page);
    await page.getByRole('combobox', { name: 'Location' }).click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name, exact: true }).click(),
    ]);
    await openPage(page, 'Purchasing', 'Purchase orders');
    await expect(page.getByText('No purchase orders yet')).toBeVisible();

    // draft an order for four sacks at the supplier's price
    await page.getByRole('main').getByRole('link', { name: 'New purchase order' }).click();
    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: supplier });
    await page.getByRole('button', { name: 'Add line' }).click();
    await expect(page.getByLabel('Stock item')).toHaveValue(stock.id);
    await page.getByLabel('Quantity').fill('4');
    await expect(page.getByRole('cell', { name: '$152.00' })).toBeVisible();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: item })).toBeVisible();
    await page.getByRole('button', { name: 'Mark as sent' }).click();
    await expect(page.getByText('Sent', { exact: true })).toBeVisible();

    // the goods arrive dearer than last time, with tax and delivery on top
    await page.getByRole('main').getByRole('link', { name: 'Receive goods' }).click();
    await page.getByLabel(`Price of ${item}`).fill('41');
    await expect(page.getByText('+7.9%')).toBeVisible();
    await expect(page.getByText(/1 thing to check/)).toBeVisible();
    await page.getByLabel('Sales tax and delivery paid').fill('5');
    await expect(page.getByText('Payable to ' + supplier)).toBeVisible();
    await page.getByRole('button', { name: 'Receive goods' }).click();
    await expect(page.getByText('Received', { exact: true })).toBeVisible();
    await expect(page.getByText('4 of 4')).toBeVisible();

    // 4 × $41.00 + $5.00 = $169.00 is owed; pay it from the bank
    await page.getByRole('main').getByRole('link', { name: 'Bills' }).click();
    const row = page.getByRole('row', { name: new RegExp(supplier) });
    await expect(row).toContainText('$169.00');
    await row.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByLabel('Amount')).toHaveValue('169.00');
    await page.getByRole('button', { name: 'Record payment' }).click();
    await expect(page.getByText('No bills here.')).toBeVisible();
    await page.getByRole('button', { name: 'Paid', exact: true }).click();
    await expect(page.getByRole('row', { name: new RegExp(supplier) })).toContainText('Paid');

    // the stock is in: 100 kg worth $169.00
    await openPage(page, 'Inventory', 'Stock items');
    const stockRow = page.getByRole('row', { name: new RegExp(item) });
    await expect(stockRow).toContainText('100.0 kg');
    await expect(stockRow).toContainText('$169.00');
  } finally {
    if (locationId) await purgeLocations([locationId]);
    await purgeCatalogue({ items: [item], suppliers: [supplier] });
  }
});

test('recipes: a prepared item made from flour, costed at the supplier price', async ({ page }) => {
  const flour = unique('E2E Tipo 00');
  const dough = unique('E2E Dough ball');
  const supplier = unique('E2E Molino');
  const { headers, businessId } = await ownerApi();
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${API}/api/v1${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(201);
    return (await res.json()) as { id: string; units: { id: string }[] };
  };
  try {
    const raw = await post(`/businesses/${businessId}/stock-items`, {
      name: flour,
      category: 'food',
      baseUnit: 'g',
      units: [{ name: 'Bag 25 kg', factorMilli: 25_000_000, isDefault: true }],
    });
    await post(`/businesses/${businessId}/stock-items`, {
      name: dough,
      category: 'food',
      baseUnit: 'each',
      isPrepared: true,
    });
    const seller = await post(`/businesses/${businessId}/suppliers`, { name: supplier });
    // $25.00 for 25 kg: $1.00 a kilogram
    await post(`/suppliers/${seller.id}/items`, {
      stockItemId: raw.id,
      unitId: raw.units[0]!.id,
      priceMinor: 2500,
    });

    await signIn(page);
    await page.goto('/inventory');
    await page.getByRole('main').getByRole('link', { name: dough }).click();
    await page.getByRole('main').getByRole('link', { name: 'Recipe' }).click();
    await expect(page.getByText('No recipe yet')).toBeVisible();

    // a batch of 20 balls uses 4 kg of flour with 5% lost
    await page.getByRole('button', { name: 'Add ingredient' }).click();
    await page.getByLabel('Stock item').selectOption({ label: flour });
    await page.getByLabel(`Quantity of ${flour}`).fill('4 kg');
    await page.getByLabel(`Waste for ${flour}`).fill('5');
    await page.getByLabel('One batch makes (each)').fill('20');
    await expect(page.getByRole('cell', { name: '$4.20' })).toBeVisible();
    await expect(page.getByText('$0.21')).toBeVisible(); // per ball

    await page.getByRole('button', { name: 'Save new version' }).click();
    await expect(page.getByText(/Valid from .* for every location/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save new version' })).toBeDisabled();
    await page.getByRole('button', { name: 'History' }).click();
    await expect(page.getByText('Current', { exact: true })).toBeVisible();
    await expect(page.getByText(/1 ingredient/)).toBeVisible();
  } finally {
    await purgeCatalogue({ items: [flour, dough], suppliers: [supplier] });
  }
});

// A bill typed by hand, line by line: the plan's example to the cent (docs/phase-8-plan.md §4.2).
test('a supplier bill in lines: it must match the invoice, then a credit note on one line', async ({
  page,
}) => {
  const name = unique('E2E Bill');
  const supplier = unique('E2E Cleaners');
  const { headers, businessId } = await ownerApi();
  let locationId: string | null = null;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${API}/api/v1${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(201);
    return (await res.json()) as { id: string };
  };
  try {
    locationId = (await post('/locations', { businessId, name, timezone: 'America/New_York' })).id;
    await post(`/businesses/${businessId}/suppliers`, {
      name: supplier,
      paymentTermsDays: 30,
      expenseOnly: true,
    });
    await signIn(page);
    await page.getByRole('combobox', { name: 'Location' }).click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name, exact: true }).click(),
    ]);
    await openPage(page, 'Purchasing', 'Bills');
    const main = page.getByRole('main');
    await main.getByRole('link', { name: 'New bill' }).click();
    await page.getByLabel('Supplier', { exact: true }).selectOption({ label: supplier });
    await page.getByLabel('Invoice number').fill('C-2291');
    await page.getByLabel('Bill date').fill('2026-12-27');
    await expect(page.getByText(/^Due .*30 days/)).toContainText('26');
    await page.getByLabel('Total on the invoice').fill('168.98');

    const line = (n: number) => main.getByRole('row').nth(n);
    const pick = (n: number, code: string) =>
      line(n)
        .getByLabel('Account')
        .locator('option', { hasText: code })
        .getAttribute('value')
        .then((v) => line(n).getByLabel('Account').selectOption(v));
    await line(1).getByLabel('Description').fill('Gloves, box of 100');
    await pick(1, '6300');
    await line(1).getByLabel('Quantity').fill('4');
    await line(1).getByLabel('Unit price').fill('12.50');
    await line(1).getByLabel('Discount').fill('10%');
    await line(1).getByLabel('Tax %').fill('8.875');
    await expect(line(1).getByLabel('Tax', { exact: true })).toHaveValue('3.99');
    await expect(line(1)).toContainText('$48.99');
    await main.getByRole('button', { name: 'Add a line' }).click();
    await line(2).getByLabel('Description').fill('Fridge repair');
    await pick(2, '6520');
    await line(2).getByLabel('Unit price').fill('120');
    await line(2).getByLabel('Tax %').fill('0');

    // a cent away from the invoice: it cannot be saved
    await expect(main.getByText('More than the invoice')).toBeVisible();
    await expect(main.getByRole('button', { name: 'Save bill' })).toBeDisabled();
    await page.getByLabel('Total on the invoice').fill('168.99');
    await expect(main.getByText('Matches the invoice')).toBeVisible();
    await main.getByRole('button', { name: 'Save bill for $168.99' }).click();

    await expect(page).toHaveURL(/\/purchasing\/bills\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: `${supplier} · C-2291` })).toBeVisible();
    await expect(main.getByRole('row', { name: /Gloves/ })).toContainText('6300');
    await expect(main.getByRole('row', { name: /Gloves/ })).toContainText('8.875%');
    await expect(main.getByText('In the books')).toBeVisible();
    await expect(main.getByRole('listitem').filter({ hasText: '2300' })).toContainText('$168.99');

    await main.getByRole('button', { name: 'Credit note' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Line').selectOption({ index: 0 });
    await expect(dialog.getByText('Up to $48.99')).toBeVisible();
    await dialog.getByLabel('Amount').fill('12.25');
    await dialog.getByLabel('Reason').fill('One box damaged');
    await dialog.getByRole('button', { name: 'Record credit note' }).click();
    await expect(main.getByRole('row', { name: /Credit note/ })).toContainText('Line 1');
    const billPage = page.url();
    await page.goto('/reports/supplier-aging');
    await expect(main.getByRole('row', { name: new RegExp(supplier) })).toContainText('$156.74');
    await main.getByRole('link', { name: 'C-2291' }).click();
    await expect(page).toHaveURL(billPage);
    await main.getByRole('button', { name: 'Pay', exact: true }).click();
    await expect(dialog.getByLabel('Amount')).toHaveValue('156.74');
    await dialog.getByRole('button', { name: 'Record payment' }).click();
    await expect(main.getByText('Paid from the bank')).toBeVisible();
    await expect(main.getByRole('row', { name: /Paid from the bank/ })).toContainText('JE-');

    // Unpaid on its day only before it was paid; the payment and the credit note are on the other tab.
    await openPage(page, 'Reports', 'Supplier bills by age', 'Finance');
    await expect(main.getByRole('table').first()).toBeVisible();
    await expect(main.getByRole('status').filter({ hasText: '2300' })).toContainText('equal');
    await expect(main.getByRole('row', { name: new RegExp(supplier) })).toHaveCount(0);
    await shot(page, 'hq-supplier-aging');
    await main.getByRole('link', { name: 'Payments', exact: true }).click();
    await expect(
      main.getByRole('region', { name: 'Payments' }).getByRole('row', { name: /C-2291/ }),
    ).toContainText('$156.74');
    await expect(
      main.getByRole('region', { name: 'Credit notes' }).getByRole('row', { name: /C-2291/ }),
    ).toContainText('One box damaged');
    await shot(page, 'hq-supplier-payments');

    // the list still opens it
    await openPage(page, 'Purchasing', 'Bills');
    await main.getByRole('button', { name: 'Paid', exact: true }).click();
    await main.getByRole('link', { name: supplier }).click();
    await expect(main.getByText('What was bought')).toBeVisible();

    // Suppliers: what is owed, by the name of its account, beside the books
    await openPage(page, 'Purchasing', 'Suppliers');
    await main.getByRole('link', { name: supplier }).click();
    await expect(main.getByRole('row', { name: new RegExp(supplier) })).toContainText('$0.00');
    await expect(main.getByText('Balance of 2300')).toBeVisible();
    await main.getByRole('link', { name: '2300 Accounts payable' }).last().click();
    await expect(page).toHaveURL(/\/finance\/ledger\?account=/);
  } finally {
    if (locationId) await purgeLocations([locationId]);
    await purgeCatalogue({ items: [], suppliers: [supplier] });
  }
});
