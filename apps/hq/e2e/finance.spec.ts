import { expect, test, type Page } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

// Phase 5 slice 4: the chart of accounts, the journal, the general ledger and the trial balance of the demo
// business. It changes nothing: the one form it sends is refused.
test('finance: chart of accounts, journal, general ledger and trial balance', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Finance' }).click();
  await expect(page.getByRole('heading', { name: 'Chart of accounts' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Assets', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Expenses', exact: true })).toBeVisible();

  // A system account: locked, with its latest postings and a link to its ledger.
  await page.getByRole('link', { name: /^1010 Card clearing/ }).click();
  await expect(page.getByRole('heading', { name: /1010 · Card clearing/ })).toBeVisible();
  await expect(
    page.getByText(/cannot be renamed, archived or used in a manual entry/),
  ).toBeVisible();
  await expect(page.getByLabel('Name')).toHaveCount(0);

  // A code that does not fit its type is refused (nothing is created).
  await page.getByRole('button', { name: 'New account' }).click();
  const dialog = page.getByRole('dialog', { name: 'New account' });
  await dialog.getByLabel('Code').fill('1999');
  await dialog.getByLabel('Name', { exact: true }).fill('E2E wrong type');
  await dialog.getByLabel('Type').selectOption('expense');
  await dialog.getByRole('button', { name: 'Add account' }).click();
  await expect(dialog.getByRole('alert')).toContainText('does not fit the type');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // General ledger of the account chosen above.
  await page.getByRole('link', { name: 'General ledger', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'General ledger' })).toBeVisible();
  await expect(page.getByLabel('Account')).toHaveValue(/.+/);
  await expect(page.getByText('Opening balance').first()).toBeVisible();
  await page.getByRole('link', { name: 'This year' }).click();
  await expect(page).toHaveURL(/range=year/);
  await expect(page.getByRole('link', { name: 'This year' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(page.getByRole('link', { name: 'This month' })).not.toHaveAttribute('aria-current');
  await expect(page.getByText('normal balance debit')).toBeVisible();
  const gl = await page.request.get(`/finance/export/ledger${new URL(page.url()).search}`);
  expect(await gl.text()).toContain('Date,Entry,Source,Description');

  // The journal: every entry of the year, searchable, each with its detail.
  await page.getByRole('link', { name: 'Journal', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Journal' })).toBeVisible();
  await expect(page).toHaveURL(/range=year/);
  await expect(page.getByText(/ · \d+ entr(y|ies)$/)).toBeVisible();
  // A freshly seeded database (CI) has posted nothing yet; the dev database has entries from earlier runs.
  const refs = page.getByRole('link', { name: /^JE-[0-9A-F]{6}$/ });
  if ((await refs.count()) === 0) {
    await expect(page.getByText('No entries on these days.')).toBeVisible();
  } else {
    const ref = (await refs.first().textContent())!;
    await page.getByLabel('Search entries').fill(ref);
    await page.getByLabel('Search entries').press('Enter');
    await expect(page.getByText(/1 entry matching/)).toBeVisible();
    await page.getByRole('link', { name: ref }).click();
    await expect(page.getByRole('heading', { name: ref })).toBeVisible();
    await expect(page.getByText(/Balanced: debits equal credits/)).toBeVisible();
    await page.getByRole('link', { name: 'Journal', exact: true }).click();
  }

  // The trial balance: every posted entry balances.
  await page.getByRole('link', { name: 'Trial balance' }).click();
  await expect(page.getByRole('heading', { name: 'Trial balance' })).toBeVisible();
  await expect(page.getByText('Balanced: debits = credits')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Total', exact: true })).toBeVisible();
  const tb = await page.request.get('/finance/export/trial-balance');
  expect(await tb.text()).toContain('Code,Account,Type,Debit,Credit');
});
