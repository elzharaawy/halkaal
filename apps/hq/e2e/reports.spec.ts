import { expect, test, type Page } from '@playwright/test';
import { openPage } from './nav';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

// Phase 5 slice 1: the reports hub (with a favourite, removed again) and the sales summary of the demo location.
test('reports: star the sales summary on the hub, open it, export it', async ({ page }) => {
  await signIn(page);
  await openPage(page, 'Reports', 'Reports');
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
  const star = page.getByRole('button', { name: /Sales summary .*favourites/ });
  const wasOn = (await star.getAttribute('aria-pressed')) === 'true';
  try {
    if (!wasOn) await star.click();
    await expect(
      page.getByRole('button', { name: 'Remove Sales summary from favourites' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('region', { name: 'Favourites' })).toContainText('Sales summary');
    await expect(page.getByText('Covers & table turns')).toBeVisible(); // not built yet: shown as later

    await page
      .getByRole('link', { name: /^Sales summary/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'Sales summary' })).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Last 7 days' }).click();
    await expect(page).toHaveURL(/range=7d/);
    await expect(page.getByText('Net sales', { exact: true })).toBeVisible();
    await expect(page.getByText('Net sales per day')).toBeVisible();
    // the summary and the books agree for the same days (invariant 2)
    await expect(page.getByText('Matches the books for these days')).toBeVisible();

    // slice 2: by item (menu engineering) and by staff, from the daily rollups
    await page.getByRole('main').getByRole('link', { name: 'By item' }).click();
    await expect(page.getByRole('heading', { name: 'Sales by item' })).toBeVisible();
    await expect(page).toHaveURL(/items\?.*range=7d/);
    await expect(page.getByText('Menu engineering')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Cost each' })).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'By staff' }).click();
    await expect(page.getByRole('heading', { name: 'Sales by staff' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Average order' })).toBeVisible();
    const people = await page.request.get('/reports/sales/staff/export?range=7d');
    expect(await people.text()).toContain('Staff,Orders,Covers');
    const items = await page.request.get('/reports/sales/items/export?range=7d');
    expect(await items.text()).toContain('Menu item,Category,Sold');
    await page.getByRole('main').getByRole('link', { name: 'Summary' }).click();
    await expect(page.getByRole('heading', { name: 'Sales summary' })).toBeVisible();

    await page.getByRole('main').getByRole('link', { name: 'Custom…' }).click();
    await expect(page.getByLabel('From')).toBeVisible();

    // slice 3: the operations reports, from the hub
    await page.goto('/reports');
    await page
      .getByRole('main')
      .getByRole('link', { name: /^Kitchen times/ })
      .click();
    await expect(page.getByRole('heading', { name: 'Kitchen times' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '90th pct' })).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Voids & refunds' }).click();
    await expect(page.getByRole('heading', { name: 'Voids & refunds' })).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Voids', exact: true }).click();
    await expect(page).toHaveURL(/kind=void/);
    await expect(page.getByText('Approved by a manager')).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Covers & table turns' }).click();
    await expect(page.getByRole('heading', { name: 'Covers & table turns' })).toBeVisible();
    await expect(page.getByText('Turns per table / day')).toBeVisible();
    for (const r of ['covers', 'kitchen-times', 'voids-refunds', 'complimentary']) {
      const file = await page.request.get(`/reports/operations/export/${r}?range=7d`);
      expect(file.headers()['content-type']).toContain('text/csv');
    }
    await page.goto('/reports/sales?range=custom');
    await expect(page.getByLabel('From')).toBeVisible();

    const csv = await page.request.get('/reports/sales/export?range=7d');
    expect(csv.headers()['content-type']).toContain('text/csv');
    const text = await csv.text();
    expect(text).toContain('Sales summary,');
    expect(text).toContain('Books: net sales,');
  } finally {
    if (!wasOn) {
      await page.goto('/reports');
      await page.getByRole('button', { name: 'Remove Sales summary from favourites' }).click();
      await expect(
        page.getByRole('button', { name: 'Add Sales summary to favourites' }),
      ).toBeVisible();
    }
  }
});
