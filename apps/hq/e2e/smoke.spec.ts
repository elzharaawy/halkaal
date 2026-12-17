import { expect, test } from '@playwright/test';

test('HQ home renders the design system shell', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Tably HQ/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Locations' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Camden High St' })).toBeVisible();

  // Primary colour token reaches the primary button.
  const bg = await page
    .getByRole('button', { name: 'Add location' })
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe('rgb(15, 118, 110)');

  // Modal opens and closes.
  await page.getByRole('button', { name: 'Add location' }).click();
  await expect(page.getByRole('dialog', { name: 'Add location' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // Dark mode toggle switches the theme class.
  await page.getByRole('button', { name: 'Toggle dark mode' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
});
