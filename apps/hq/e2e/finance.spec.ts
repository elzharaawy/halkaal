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

// Phase 5 slice 4: the chart of accounts, the journal, the general ledger and the trial balance of the demo
// business. It changes nothing: the one form it sends is refused.
test('finance: chart of accounts, journal, general ledger and trial balance', async ({ page }) => {
  await signIn(page);
  await openPage(page, 'Finance', 'Chart of accounts', 'Books');
  await expect(page.getByRole('heading', { name: 'Chart of accounts' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Assets', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Expenses', exact: true })).toBeVisible();

  // A system account: locked, with its latest postings and a link to its ledger.
  await page
    .getByRole('main')
    .getByRole('link', { name: /^1010 Card clearing/ })
    .click();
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
  await page
    .getByRole('main')
    .getByRole('link', { name: 'General ledger', exact: true })
    .last()
    .click();
  await expect(page.getByRole('heading', { name: 'General ledger' })).toBeVisible();
  await expect(page.getByRole('main').getByLabel('Account')).toHaveValue(/.+/);
  await expect(page.getByText('Opening balance', { exact: true }).first()).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'This year' }).click();
  await expect(page).toHaveURL(/range=year/);
  await expect(page.getByRole('main').getByRole('link', { name: 'This year' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(
    page.getByRole('main').getByRole('link', { name: 'This month' }),
  ).not.toHaveAttribute('aria-current');
  await expect(page.getByText('normal balance debit')).toBeVisible();
  const gl = await page.request.get(`/finance/export/ledger${new URL(page.url()).search}`);
  expect(await gl.text()).toContain('Date,Entry,Source,Description');

  // The journal: every entry of the year, searchable, each with its detail.
  await page.getByRole('main').getByRole('link', { name: 'Journal', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Journal' })).toBeVisible();
  await expect(page).toHaveURL(/range=year/);
  await expect(page.getByText(/ · \d+ entr(y|ies)$/)).toBeVisible();
  // A freshly seeded database (CI) has posted nothing yet; the dev database has entries from earlier runs.
  const refs = page.getByRole('main').getByRole('link', { name: /^JE-\d{6}$/ });
  if ((await refs.count()) === 0) {
    await expect(page.getByText('No entries on these days.')).toBeVisible();
  } else {
    const ref = (await refs.first().textContent())!;
    await page.getByLabel('Search entries').fill(ref);
    await page.getByLabel('Search entries').press('Enter');
    await expect(page.getByText(/1 entry matching/)).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: ref }).click();
    await expect(page.getByRole('heading', { name: ref })).toBeVisible();
    await expect(page.getByText(/Balanced: debits equal credits/)).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Journal', exact: true }).click();
  }

  // The trial balance: every posted entry balances.
  await page.getByRole('main').getByRole('link', { name: 'Trial balance' }).click();
  await expect(page.getByRole('heading', { name: 'Trial balance' })).toBeVisible();
  await expect(page.getByText('Balanced: debits = credits')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Total', exact: true })).toBeVisible();
  const tb = await page.request.get('/finance/export/trial-balance');
  expect(await tb.text()).toContain('Code,Account,Type,Debit,Credit');
});

// Phase 5 slice 5: a manual journal posts at once, whatever the amount, and is changed and deleted from its entry
// (each leaves the old one behind, cancelled); a draft is kept and withdrawn. The books end as they began.
test('finance: manual journal, change, delete and a draft', async ({ page }) => {
  await signIn(page);
  const journal = async (description: string, amount: string) => {
    await page.goto('/finance/journal');
    await page.getByRole('main').getByRole('link', { name: 'New journal' }).click();
    await expect(page.getByRole('heading', { name: 'New journal' })).toBeVisible();
    await page.getByLabel('Reference').fill(description);
    await page
      .getByLabel('Account of line 1')
      .selectOption({ label: '6300 Cleaning and supplies' });
    await page.getByLabel('Debit of line 1').fill(amount);
    await page.getByLabel('Account of line 2').selectOption({ label: '2300 Accounts payable' });
    await page.getByLabel('Credit of line 2').fill(String(Number(amount) - 1));
    await expect(page.getByText(/Out of balance by \$1\.00/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Post journal' })).toBeDisabled();
    await page.getByLabel('Credit of line 2').fill(amount);
    await expect(page.getByText(/^Balanced\./)).toBeVisible();
  };

  await journal('E2E accrual large', '650.00');
  await page.getByRole('button', { name: 'Post journal' }).click();
  await expect(page.getByRole('heading', { name: /^JE-\d{6}$/ })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Manual entry' })).toBeVisible();
  const first = (await page.getByRole('heading', { name: /^JE-\d{6}$/ }).textContent())!;

  // Change: a reason, and the form filled with the entry.
  await page.getByRole('main').getByRole('link', { name: 'Change' }).click();
  await expect(page.getByRole('heading', { name: `Change ${first}` })).toBeVisible();
  await expect(page.getByLabel('Debit of line 1')).toHaveValue('650.00');
  await page.getByLabel('Debit of line 1').fill('560.00');
  await page.getByLabel('Credit of line 2').fill('560.00');
  await expect(page.getByRole('button', { name: 'Post the change' })).toBeDisabled();
  await page.getByLabel('Why is it changed?').fill('E2E digits swapped');
  await page.getByRole('button', { name: 'Post the change' }).click();
  await expect(page.getByText(`Corrects ${first}`)).toBeVisible();
  const second = (await page.getByRole('heading', { name: /^JE-\d{6}$/ }).textContent())!;
  await page.getByRole('main').getByRole('link', { name: first }).first().click();
  const note = page.getByRole('main').getByRole('status', { name: 'Changed' });
  await expect(note).toContainText('E2E digits swapped');
  await expect(note.getByRole('link', { name: second })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Change' })).toHaveCount(0);

  // Delete: a reason and a tick.
  await note.getByRole('link', { name: second }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete ${second}` });
  await dialog.getByLabel('Reason').fill('E2E clean up');
  await expect(dialog.getByRole('button', { name: 'Delete entry' })).toBeDisabled();
  await dialog.getByLabel(/^Take .* out of the books/).check();
  await dialog.getByRole('button', { name: 'Delete entry' }).click();
  await expect(page.getByRole('main').getByRole('status', { name: 'Deleted' })).toContainText(
    'E2E clean up',
  );

  // The journal hides both and their opposites until asked.
  await page.goto('/finance/journal');
  const entries = page.getByRole('table', { name: 'Journal entries' });
  await expect(entries.getByRole('link', { name: first })).toHaveCount(0);
  await expect(entries.getByRole('link', { name: second })).toHaveCount(0);
  await page.getByRole('switch', { name: 'Show cancelled entries' }).click();
  await expect(entries.getByRole('row').filter({ hasText: first }).first()).toContainText(
    'Changed',
  );
  await expect(entries.getByRole('link', { name: second })).toBeVisible();

  await journal('E2E accrual draft', '650.00');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { name: 'Manual entry' })).toBeVisible();
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve and post' })).toHaveCount(0);
  await page.goto('/finance/journal');
  await page.getByRole('main').getByRole('link', { name: 'E2E accrual draft' }).click();
  await page.getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByText('Withdrawn', { exact: true })).toBeVisible();
});

// Phase 5 slice 6: the profit and loss (consolidated, compared, by location) and the balance sheet. Reads only.
test('finance: profit and loss and balance sheet', async ({ page }) => {
  await signIn(page);
  await page.goto('/finance/journal');
  await page.getByRole('main').getByRole('link', { name: 'Profit & loss' }).click();
  await expect(page.getByRole('heading', { name: 'Profit & loss' })).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('cell', { name: 'Revenue', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Gross profit' })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Net profit' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Change' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: '% of sales' })).toBeVisible();
  await expect(page.getByText('accrual basis')).toBeVisible();

  await page.getByLabel('Columns').selectOption('location');
  await expect(table.getByRole('columnheader', { name: 'Total' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Change' })).toHaveCount(0);

  await page.getByRole('main').getByRole('link', { name: 'Balance sheet' }).click();
  await expect(page.getByRole('heading', { name: 'Balance sheet' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Total liabilities & equity' })).toBeVisible();
  await expect(page.getByText(/^Assets equal liabilities plus equity/)).toBeVisible();
  await page.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByText('Assets equal liabilities plus equity on both dates.')).toBeVisible();
});
