import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { e2eMenu } from './menu';
import { openPage, switchTo } from './nav';
import { purgeLocations } from './purge';

// HQ > Live shifts, Expenses and Payments, at a location of the test's own that is removed again with its books.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const usd = (minor: number) =>
  (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Pictures for docs/design/08 sidebar: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function venue(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (method: 'get' | 'post', url: string, data?: object) => {
    const r = await request[method](`${API}${url}`, { headers, ...(data ? { data } : {}) });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const { locations } = await call('get', '/locations');
  const name = `E2E Money ${Date.now().toString(36)}`;
  const { id } = await call('post', '/locations', {
    businessId: locations[0].businessId,
    name,
    timezone: 'America/New_York',
  });
  const items = await e2eMenu(request, API, headers, id);
  const sell = async (method: 'cash' | 'card', tipMinor: number) => {
    let order = await call('post', '/orders', { locationId: id, type: 'takeaway', covers: 1 });
    order = await call('post', `/orders/${order.id}/lines`, {
      menuItemId: items.lasagne.id,
      course: 1,
    });
    order = (await call('post', `/orders/${order.id}/send`, { version: order.version })).order;
    await call('post', `/orders/${order.id}/payments`, {
      method,
      amountMinor: order.totalMinor,
      tipMinor,
      ...(method === 'cash' ? { tenderedMinor: order.totalMinor + tipMinor } : {}),
    });
    return order as { id: string; totalMinor: number };
  };
  return { id: id as string, name, call, sell };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

/** The page's own location select, not the sidebar's. */
const choose = async (page: Page, name: string) => {
  await page
    .getByRole('main')
    .getByRole('combobox', { name: 'Location' })
    .selectOption({ label: name });
  await expect(page).toHaveURL(/location=/);
};
async function csvOf(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('main').getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menuitem', { name: 'CSV', exact: true }).click();
  return readFile(await (await download).path(), 'utf8');
}

test('live shifts and payments: an open drawer, its count, and money that matches the sales report', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const v = await venue(request);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const shift = await v.call('post', `/locations/${v.id}/shifts`, { openingFloatMinor: 10_000 });
    const { totalMinor } = await v.sell('cash', 0);
    const card = await v.sell('card', 500);
    await signIn(page);

    await openPage(page, 'Operations', 'Live shifts');
    await expect(page.getByRole('heading', { name: 'Live shifts' })).toBeVisible();
    await choose(page, v.name);
    const now = page.getByRole('region', { name: v.name });
    await expect(now).toContainText('opened by Olivia Harbour');
    await expect(now).toContainText(usd(totalMinor));
    await expect(now).toContainText(usd(10_000 + totalMinor));
    await expect(page.getByText('No drawer was closed on these days.')).toBeVisible();

    // Closed $2.00 short on the till; the page follows by itself.
    await v.call('post', `/shifts/${shift.id}/count`, { count: { '1': 9_800 + totalMinor } });
    await v.call('post', `/shifts/${shift.id}/close`, {});
    const row = page.getByRole('table', { name: 'Past shifts' }).getByRole('row').nth(1);
    await expect(row).toContainText('short', { timeout: 25_000 });
    await expect(row).toContainText(usd(9_800 + totalMinor));
    await expect(now).toContainText('Drawer closed');
    await shot(page, 'live-shifts');

    await v.call('post', `/orders/${card.id}/refunds`, {
      method: 'card',
      reason: 'E2E refund',
      includeTips: true,
    });
    await openPage(page, 'Reports', 'Payments', 'Sales');
    await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
    await choose(page, v.name);
    const rows = page
      .getByRole('table', { name: 'Payments and refunds' })
      .getByRole('row')
      .filter({ hasText: v.name });
    await expect(rows).toHaveCount(3);
    await expect(page.getByText('Matches the sales report for these days')).toBeVisible();
    await expect(rows.filter({ hasText: 'E2E refund' })).toContainText(`−${usd(totalMinor + 500)}`);
    await shot(page, 'payments');
    const file = await csvOf(page);
    expect(file).toContain('E2E refund');
    expect(file).toContain((totalMinor / 100).toFixed(2));
    await page.getByRole('combobox', { name: 'Kind' }).selectOption({ label: 'Refunds' });
    await expect(rows).toHaveCount(1);
    await page.getByRole('combobox', { name: 'Method' }).selectOption({ label: 'Cash' });
    await expect(page.getByText('No payments match these filters.')).toBeVisible();
  } finally {
    await purgeLocations([v.id]);
  }
});

test('expenses: recorded with a photo, listed, exported and undone', async ({ page, request }) => {
  const v = await venue(request);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);
    // Expenses open on this month, by the day of the location HQ is on.
    await switchTo(page, v.name);
    await openPage(page, 'Finance', 'Expenses');
    await expect(page.getByRole('heading', { name: 'Expenses' })).toBeVisible();
    await choose(page, v.name);
    await page.getByRole('button', { name: 'Record expense' }).click();
    const form = page.getByRole('dialog', { name: 'Record expense' });
    await expect(form.getByLabel('Location')).toHaveValue(v.id);
    await form.getByLabel('Amount').fill('42.50');
    await form.getByLabel('Category').selectOption({ label: 'Cleaning and supplies' });
    await expect(form.getByText('The drawer there is closed')).toBeVisible();
    await form.getByLabel('Note (optional)').fill('E2E mops');
    // A page of the product stands in for the receipt: a real, large picture.
    await form.getByLabel('Receipt photo (optional)').setInputFiles({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: await page.screenshot(),
    });
    await expect(
      form.getByText('Posts: Cleaning and supplies +$42.50 · Bank −$42.50'),
    ).toBeVisible();
    await shot(page, 'expense-form');
    await form.getByRole('button', { name: 'Record expense' }).click();
    await expect(form).toBeHidden();

    const table = page.getByRole('table', { name: 'Expenses' });
    const rows = table.getByRole('row').filter({ hasText: v.name });
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Expense: E2E mops');
    await expect(rows).toContainText('$42.50');
    const href = await rows.getByRole('link', { name: 'Receipt' }).getAttribute('href');
    const photo = await page.request.get(href!);
    expect(photo.status()).toBe(200);
    expect(photo.headers()['content-type']).toMatch(/^image\/(jpeg|png)$/);
    expect(photo.headers()['cache-control']).toBe('private, no-store');
    // Not for someone signed out.
    const anyone = await request.get(new URL(href!, page.url()).href, { maxRedirects: 0 });
    expect(anyone.status()).toBe(302);

    await rows.getByRole('button', { name: 'Undo expense' }).click();
    const undo = page.getByRole('dialog', { name: 'Undo expense' });
    await undo.getByLabel('Reason').fill('Typed for a test');
    await undo.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(undo).toBeHidden();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Reversal' })).toContainText('−$42.50');
    await expect(table).toContainText('Undone by Olivia Harbour: Typed for a test');
    await shot(page, 'expenses');
    const file = await csvOf(page);
    expect(file).toContain('Expense: E2E mops');
    expect(file).toContain('-42.50');
    await page.getByRole('combobox', { name: 'Source' }).selectOption({ label: 'Payroll' });
    await expect(page.getByText('No expenses match these filters.')).toBeVisible();
  } finally {
    await purgeLocations([v.id]);
  }
});
