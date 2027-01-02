import { expect, test } from '@playwright/test';
import path from 'node:path';
import { purgeMenuCategories } from './purge';

// Menu > Categories & tax: which account a category's sales go to is chosen when it is added, and can be changed.

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

test('choose the sales account of a menu category', async ({ page }) => {
  const name = `E2E Cocktails ${Date.now().toString(36)}`;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  try {
    await page.goto('/menu/setup');
    const main = page.getByRole('main');
    const add = main.locator('form').filter({ has: page.getByLabel('New category') });
    await add.getByLabel('New category').fill(name);
    // Nothing is chosen for them, and it is not added without.
    await expect(add.getByLabel('Sales account')).toHaveValue('');
    await add.getByRole('button', { name: 'Add' }).click();
    await expect(add.getByLabel('Sales account')).toBeFocused();
    await expect(add.getByRole('option', { name: /4900/ })).toHaveCount(0);
    await add.getByLabel('Sales account').selectOption({ label: '4010 Beverage sales' });
    await add.getByRole('button', { name: 'Add' }).click();

    const account = main.getByLabel(`Sales account of ${name}`);
    const row = main.locator('form').filter({ has: page.getByLabel(`Sales account of ${name}`) });
    await expect(account.locator('option:checked')).toHaveText('4010 Beverage sales');
    await expect(row).not.toContainText('Looks like');

    await account.selectOption({ label: '4000 Food sales' });
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(row).toContainText('Looks like drinks, but sells to 4000 Food sales.');
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({
        path: path.join(process.env.SIDEBAR_SHOTS, 'menu-setup.png'),
        fullPage: true,
      });
    await page.reload();
    await expect(account.locator('option:checked')).toHaveText('4000 Food sales');
  } finally {
    await purgeMenuCategories([name]);
  }
});
