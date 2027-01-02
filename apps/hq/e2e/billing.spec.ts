import { expect, test } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 7 slice 2: the owner pays for Pro through the fake processor's hosted pages (test mode, no card), a payment
// then fails at the processor (HQ warns) and is paid again. It ends with the demo organisation active on Pro, so the
// other tests keep their features.
test('plan & billing: subscribe through the processor, a failed payment, pay it again', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await page.goto('/settings/plan');
  await page.getByRole('button', { name: 'Change plan' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change plan' });
  await expect(dialog.getByText('Prices are not set yet')).toBeVisible();
  await dialog.getByText('Pro', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();

  // The processor's page, outside HQ.
  await expect(
    page.getByText('Test mode: fake payment processor, no card is charged'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Subscribe to Tably Pro' })).toBeVisible();
  await page.getByRole('button', { name: 'Pay with the test card' }).click();

  await expect(page).toHaveURL(/\/settings\/plan\?checkout=done/);
  await expect(page.getByRole('status')).toContainText('The payment processor confirms the plan');
  const invoices = page.getByRole('table', { name: 'Invoices' });
  await expect(invoices.getByRole('row')).not.toHaveCount(1);

  // At the processor: the card is declined at renewal.
  await page.getByRole('button', { name: 'Manage payment card' }).click();
  await page.getByRole('button', { name: 'Simulate a failed payment' }).click();
  await expect(page.getByTestId('status')).toHaveText('past_due');
  await page.getByRole('link', { name: 'Back to Tably' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'The last payment for Tably did not go through',
  );
  await expect(page.getByText('Past due', { exact: true })).toBeVisible();

  // Paying the open invoice clears the warning.
  await page.getByRole('button', { name: 'Manage payment card' }).click();
  await page.getByRole('button', { name: 'Pay the open invoice' }).click();
  await expect(page.getByTestId('status')).toHaveText('active');
  await page.getByRole('link', { name: 'Back to Tably' }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
