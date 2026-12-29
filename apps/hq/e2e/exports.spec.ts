import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { purgeSchedules } from './purge';

// The Export menu: the same four choices on every report and finance page, files with the page's own filters, and an
// e-mail schedule that starts with the page's report and location.

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

/** Every page with the menu; true = it can be e-mailed on a schedule. */
const PAGES: [string, boolean][] = [
  ['/reports/sales', true],
  ['/reports/sales/items', true],
  ['/reports/sales/staff', true],
  ['/reports/sales/sections', true],
  ['/reports/sales/modifiers', true],
  ['/reports/payments', true],
  ['/reports/operations', true],
  ['/reports/operations/kitchen', true],
  ['/reports/operations/voids', true],
  ['/reports/operations/complimentary', true],
  ['/reports/operations/discounts', true],
  ['/reports/labour', true],
  ['/reports/inventory?tab=value', true],
  ['/reports/inventory?tab=usage', false],
  ['/reports/inventory?tab=theoretical', true],
  ['/reports/inventory?tab=waste', true],
  ['/reports/inventory?tab=prices', false],
  ['/reports/purchasing', true],
  ['/reports/items-without-cost', true],
  ['/finance/profit-loss', true],
  ['/finance/balance-sheet', true],
  ['/finance/cash-flow', true],
  ['/finance/sales-tax', true],
  ['/finance/journal', false],
  ['/finance/ledger', false],
  ['/finance/trial-balance', false],
  ['/finance/expenses', false],
  ['/finance/assets', false],
  ['/finance/close', false],
  ['/customers', false],
  ['/guest-credit', false],
  ['/reports/customer-ledger', false],
  ['/reports/write-offs', false],
  ['/reports/credit-transfers', false],
  ['/reports/staff-credit', false],
  ['/reports/operations/reprints', true],
  ['/reports/supplier-aging', true],
  ['/reports/supplier-aging?tab=payments', false],
];

const openMenu = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: 'Export', exact: true }).click();

test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
});

test('every report and finance page exports CSV, Excel and PDF', async ({ page }) => {
  test.setTimeout(180_000);
  for (const [address, scheduled] of PAGES) {
    await page.goto(address);
    const print = page.getByRole('main').getByRole('link', { name: 'Print', exact: true });
    await expect(print, address).toHaveAttribute('target', '_blank');
    const opened = await page.request.get((await print.getAttribute('href'))!);
    expect(opened.headers()['content-type'], `${address} Print`).toContain('application/pdf');
    expect(opened.headers()['content-disposition'], `${address} Print`).toContain('inline');
    await openMenu(page);
    const menu = page.getByRole('menu');
    for (const [name, type, start] of [
      ['CSV', 'text/csv', '\uFEFF'],
      ['Excel (.xlsx)', 'spreadsheetml.sheet', 'PK'],
      ['PDF', 'application/pdf', '%PDF'],
    ] as const) {
      const href = await menu.getByRole('menuitem', { name, exact: true }).getAttribute('href');
      const file = await page.request.get(href!);
      expect(file.status(), `${address} ${name}`).toBe(200);
      expect(file.headers()['content-type'], `${address} ${name}`).toContain(type);
      expect((await file.body()).toString('utf8').startsWith(start), `${address} ${name}`).toBe(
        true,
      );
    }
    await expect(menu.getByRole('menuitem', { name: 'Email schedule…' }), address).toHaveCount(
      scheduled ? 1 : 0,
    );
  }
});

test('a file has the page’s filters, and downloads from the menu', async ({ page }) => {
  await page.goto('/reports/operations/voids?range=7d&kind=void');
  await openMenu(page);
  await shot(page, 'export-menu');
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'CSV', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^voids-refunds-.*\.csv$/);
  const rows = (await readFile(await file.path(), 'utf8')).trim().split('\r\n').slice(1);
  expect(rows.every((r) => r.includes(',void,'))).toBe(true);
  expect((await page.request.get('/reports/sales/export?format=docx')).status()).toBe(400);
});

test('Email schedule starts with the page’s report and location, as a CSV', async ({ page }) => {
  const started = new Date();
  try {
    await page.goto('/reports/operations/kitchen');
    const select = page.getByRole('main').getByRole('combobox', { name: 'Location' });
    const several = (await select.count()) > 0;
    if (several) {
      await select.selectOption({ label: 'Camden High St' });
      await expect(page).toHaveURL(/location=/);
    }
    await openMenu(page);
    await page.getByRole('menuitem', { name: 'Email schedule…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Schedule a report' });
    await expect(dialog.getByLabel('Report').locator('option:checked')).toHaveText('Kitchen times');
    await expect(dialog.getByLabel('Location').locator('option:checked')).toHaveText(
      'Camden High St',
    );
    await expect(dialog.getByLabel('File').locator('option')).toHaveText([
      'CSV',
      'Excel (.xlsx)',
      'PDF',
    ]);
    await expect(dialog.getByLabel('File')).toHaveValue('csv');
    // No mail service here: the form says so.
    await expect(dialog.getByRole('status')).toContainText('Email isn’t set up yet');
    await shot(page, 'export-schedule');
    await dialog.getByLabel('File').selectOption('pdf');
    const olivia = dialog.getByRole('checkbox', { name: /Olivia Harbour/ });
    await olivia.check();
    await dialog.getByRole('button', { name: 'Save schedule' }).click();
    const saved = page.getByRole('dialog', { name: 'Schedule saved' });
    await saved.getByRole('link', { name: /Scheduled/ }).click();
    const item = page
      .getByRole('list', { name: 'Scheduled reports' })
      .getByRole('listitem')
      .filter({ hasText: 'Kitchen times · Camden High St' });
    await expect(item).toContainText('PDF');
    await expect(page.getByText('Email isn’t set up yet')).toBeVisible();
    await shot(page, 'export-hub');
    await item.getByRole('button').click();
    await expect(
      page.getByRole('dialog', { name: 'Change a schedule' }).getByLabel('File'),
    ).toHaveValue('pdf');
  } finally {
    await purgeSchedules('Olivia Harbour', started);
  }
});
