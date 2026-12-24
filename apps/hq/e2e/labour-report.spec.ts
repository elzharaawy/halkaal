import { expect, test } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 6 slice 8: the labour report from the hub's Staff section, with its CSV. Reads only; changes nothing.
test('labour report: open it from the hub and export it', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await page.goto('/reports');
  await page
    .getByRole('link', { name: /^Labour/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Labour', exact: true })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Last 7 days' }).click();
  await expect(page).toHaveURL(/range=7d/);
  for (const tile of ['Labour cost', 'Labour %', 'Sales per labour hour'])
    await expect(page.getByText(tile, { exact: true }).first()).toBeVisible();
  await expect(page.getByText('From the books')).toBeVisible();
  const roles = page.getByRole('table', { name: 'Labour by job role' });
  await expect(roles.getByRole('columnheader', { name: 'Rota hours' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Labour by day' })).toBeVisible();

  const csv = await page.request.get('/reports/labour/export?range=7d');
  expect(csv.headers()['content-type']).toContain('text/csv');
  const text = await csv.text();
  expect(text).toContain('Job role,Hours,Overtime hours,Cost,% of sales,Rota hours');
  expect(text).toContain('Cost basis,Pay rates');
});
