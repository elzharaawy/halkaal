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
