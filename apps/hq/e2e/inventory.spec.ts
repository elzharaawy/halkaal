import { expect, test, type Page } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`;
const unique = (prefix: string) => `${prefix} ${Date.now().toString(36)}`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

/** Archive what the test made (there is no delete: stock is history), through the API. */
async function archive(names: { item: string; supplier: string }) {
  const login = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: OWNER.email, password: OWNER.password }),
  });
  const { accessToken } = (await login.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const me = (await (await fetch(`${API}/api/v1/locations`, { headers })).json()) as {
    locations: { businessId: string }[];
  };
  const businessId = me.locations[0]!.businessId;
  const items = (await (
    await fetch(`${API}/api/v1/businesses/${businessId}/stock-items`, { headers })
  ).json()) as {
    items: { id: string; name: string }[];
  };
  for (const i of items.items.filter((x) => x.name === names.item))
    await fetch(`${API}/api/v1/stock-items/${i.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isActive: false }),
    });
  const suppliers = (await (
    await fetch(`${API}/api/v1/businesses/${businessId}/suppliers`, { headers })
  ).json()) as {
    suppliers: { id: string; name: string }[];
  };
  for (const s of suppliers.suppliers.filter((x) => x.name === names.supplier))
    await fetch(`${API}/api/v1/suppliers/${s.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isActive: false }),
    });
}

test('catalogue: add a stock item, buy it from a new supplier, archive both', async ({ page }) => {
  const item = unique('E2E Flour');
  const supplier = unique('E2E Mill');
  try {
    await signIn(page);
    await page.getByRole('link', { name: 'Inventory' }).click();
    await expect(page.getByRole('heading', { name: 'Stock items' })).toBeVisible();

    // a new item with its first purchase unit; the reorder level is typed in kilograms
    await page.getByRole('button', { name: 'New stock item' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#item-name').fill(item);
    await dialog.locator('#item-par').fill('5 kg');
    await dialog.locator('#unit-name').fill('Bag 25 kg');
    await dialog.locator('#unit-size').fill('25 kg');
    await dialog.getByRole('button', { name: 'Add item' }).click();
    const row = page.getByRole('row', { name: new RegExp(item) });
    await expect(row).toContainText('Bag 25 kg');
    await expect(row).toContainText('5.0 kg');

    // its page: add a second unit, written in pounds
    await row.getByRole('link', { name: item }).click();
    await expect(page.getByText('How it is bought')).toBeVisible();
    await page.locator('#unit-name').fill('Sack 50 lb');
    await page.locator('#unit-size').fill('50 lb');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Sack 50 lb', exact: true })).toBeVisible();
    await expect(page.getByRole('row', { name: /Sack 50 lb/ })).toContainText('22.68 kg');

    // a supplier that sells it
    await page.getByRole('link', { name: 'Purchasing' }).click();
    await page.getByRole('link', { name: 'Suppliers' }).click();
    await expect(page).toHaveURL(/\/purchasing\/suppliers/);
    await page.getByRole('button', { name: 'New supplier' }).click();
    await page.getByRole('dialog').getByLabel('Name').fill(supplier);
    await page.getByRole('dialog').getByLabel('Pay within (days)').fill('30');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('link', { name: supplier }).click();
    await expect(page.getByText('Net 30 days')).toBeVisible();

    await page.getByRole('combobox', { name: 'Sells' }).click();
    await page.getByRole('option', { name: item }).click();
    await page.locator('#add-price').fill('38');
    await page.getByRole('button', { name: `Add to ${supplier}` }).click();
    await expect(page.getByRole('row', { name: new RegExp(item) })).toContainText('Bag 25 kg');
    await expect(page.getByLabel('Price', { exact: true })).toHaveValue('38.00');

    // and the item's page lists the supplier with the price
    await page.goto('/inventory');
    await page.getByRole('link', { name: item }).click();
    await expect(page.getByRole('link', { name: supplier })).toBeVisible();
    await expect(page.getByRole('cell', { name: '$38.00' })).toBeVisible();
  } finally {
    await archive({ item, supplier });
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

// A first count can be posted once per location, so this test makes a location of its own. Locations (and their
// opening stock) are history and stay in the dev database, like the ones the smoke test adds.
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

  await signIn(page);
  await page.getByRole('combobox', { name: 'Location' }).click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
    page.getByRole('option', { name, exact: true }).click(),
  ]);
  await page.getByRole('link', { name: 'Inventory' }).click();
  await page.getByRole('link', { name: 'Counts' }).click();
  await expect(page.getByText('No counts yet')).toBeVisible();
  await page.getByRole('button', { name: 'Start opening stock count' }).click();
  await expect(page.getByRole('heading', { name: 'Opening stock' })).toBeVisible();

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
  await page.getByRole('link', { name: 'Stock items' }).click();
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
});

// Orders, receiving and bills at a location of the test's own (stock and the books are history, so they stay).
test('purchasing: order, receive with a price jump and tax, then pay the bill', async ({
  page,
}) => {
  const name = unique('E2E Buy');
  const item = unique('E2E Semolina');
  const supplier = unique('E2E Granary');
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
    await post('/locations', { businessId, name, timezone: 'America/New_York' });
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
    await page.getByRole('link', { name: 'Purchasing' }).click();
    await expect(page.getByText('No purchase orders yet')).toBeVisible();

    // draft an order for four sacks at the supplier's price
    await page.getByRole('link', { name: 'New purchase order' }).click();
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
    await page.getByRole('link', { name: 'Receive goods' }).click();
    await page.getByLabel(`Price of ${item}`).fill('41');
    await expect(page.getByText('+7.9%')).toBeVisible();
    await expect(page.getByText(/1 thing to check/)).toBeVisible();
    await page.getByLabel('Sales tax and delivery paid').fill('5');
    await expect(page.getByText('Payable to ' + supplier)).toBeVisible();
    await page.getByRole('button', { name: 'Receive goods' }).click();
    await expect(page.getByText('Received', { exact: true })).toBeVisible();
    await expect(page.getByText('4 of 4')).toBeVisible();

    // 4 × $41.00 + $5.00 = $169.00 is owed; pay it from the bank
    await page.getByRole('link', { name: 'Bills' }).click();
    const row = page.getByRole('row', { name: new RegExp(supplier) });
    await expect(row).toContainText('$169.00');
    await row.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByLabel('Amount')).toHaveValue('169.00');
    await page.getByRole('button', { name: 'Record payment' }).click();
    await expect(page.getByText('No bills here.')).toBeVisible();
    await page.getByRole('button', { name: 'Paid', exact: true }).click();
    await expect(page.getByRole('row', { name: new RegExp(supplier) })).toContainText('Paid');

    // the stock is in: 100 kg worth $169.00
    await page.getByRole('link', { name: 'Inventory' }).click();
    const stockRow = page.getByRole('row', { name: new RegExp(item) });
    await expect(stockRow).toContainText('100.0 kg');
    await expect(stockRow).toContainText('$169.00');
  } finally {
    await archive({ item, supplier });
  }
});
