import { expect, test } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 7 slice 1: the plan page. The seed starts the demo organisation on a Pro trial, and plan prices are
// placeholders until Tably's operator sets them. Reads only; changes nothing.
test('plan & billing: the Pro trial, its locations and prices not set yet', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('main').getByRole('link', { name: 'Plan & billing' }).click();
  await expect(page.getByRole('heading', { name: 'Plan & billing' })).toBeVisible();
  // Trialing on a fresh database; active once billing.spec has paid through the fake processor.
  await expect(page.getByText(/^(Trialing|Active)$/)).toBeVisible();
  // The dev seed sets the demo organisation's own limit high, as browser tests keep adding locations.
  await expect(page.getByText(/Pro allows 5/)).toBeVisible();
  await expect(page.getByText('Price not set', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What Pro includes' })).toBeVisible();
  await expect(page.getByText('Relay (offline at the venue)')).toBeVisible();
  await expect(page.getByText(/^Core: .*up to 2 locations\. Price not set\.$/)).toBeVisible();
});
