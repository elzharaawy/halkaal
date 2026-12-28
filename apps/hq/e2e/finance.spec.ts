import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { openPage } from './nav';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
async function shot(page: Page, name: string) {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
}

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

// Phase 9 slice 2: money put in shows on the cash flow statement down to its entry; a transfer goes from its preview to the
// journal; what an account counts as is chosen on it, and who did so is kept. The books end as they began.
test('finance: cash flow, a balance transfer and what counts as cash', async ({ page }) => {
  await signIn(page);
  const main = page.getByRole('main');
  const title = page.getByRole('heading', { name: /^JE-\d{6}$/ });
  const takeOut = async () => {
    await page.getByRole('button', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: /^Delete JE-/ });
    await dialog.getByLabel('Reason').fill('E2E clean up');
    await dialog.getByLabel(/^Take .* out of the books/).check();
    await dialog.getByRole('button', { name: 'Delete entry' }).click();
    await expect(main.getByRole('status', { name: 'Deleted' })).toBeVisible();
  };

  await page.goto('/finance/journal/new');
  await page.getByLabel('Reference').fill('E2E money put in');
  const debit = page.getByLabel('Account of line 1');
  const bank = await debit.locator('option', { hasText: /^1100 / }).textContent();
  await debit.selectOption({ label: bank! });
  await page.getByLabel('Debit of line 1').fill('700.10');
  await page.getByLabel('Account of line 2').selectOption({ label: '3900 Opening Balance Equity' });
  await page.getByLabel('Credit of line 2').fill('700.10');
  await page.getByRole('button', { name: 'Post journal' }).click();
  await expect(title).toBeVisible();
  const putIn = (await title.textContent())!;
  const putInUrl = page.url();

  await openPage(page, 'Finance', 'Cash flow', 'Statements');
  await expect(page.getByRole('heading', { name: 'Cash flow' })).toBeVisible();
  await expect(page.getByText(/^Opening cash and every line add up to/)).toBeVisible();
  const statement = page.getByRole('region', { name: 'Statement' });
  await expect(statement.getByRole('cell', { name: 'Card payments not yet paid out' })).toHaveCount(
    2,
  );
  // Nine tabs in a row: the page is no wider than a laptop's screen.
  expect(
    await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    }),
  ).toBe(0);
  await shot(page, 'cash-flow');
  await statement.getByRole('link', { name: '3900 Opening Balance Equity' }).click();
  await expect(
    page.getByRole('heading', { name: '3900 Opening Balance Equity' }).first(),
  ).toBeVisible();
  const row = page
    .getByRole('region', { name: 'Entries' })
    .getByRole('row')
    .filter({ hasText: putIn });
  await expect(row).toContainText('$700.10');
  await shot(page, 'cash-flow-line');
  await row.getByRole('link', { name: putIn }).click();
  await expect(page.getByRole('heading', { name: putIn })).toBeVisible();

  // The transfer: chosen, looked at, posted.
  await openPage(page, 'Finance', 'Transfer balances', 'Books');
  await page.getByLabel('Kind').selectOption('equity');
  await page.getByRole('checkbox', { name: /3900/ }).check();
  await page.getByLabel(/^Move from /).fill('700.10');
  const to = page.getByLabel('To', { exact: true });
  const equity = await to.locator('option', { hasText: /^3000 / }).getAttribute('value');
  await to.selectOption(equity!);
  const preview = page.getByRole('region', { name: 'What will post' });
  await expect(preview.getByRole('row', { name: /3900/ })).toBeVisible();
  await expect(preview.getByRole('row', { name: /3000/ })).toBeVisible();
  const send = preview.getByRole('button', { name: 'Transfer $700.10' });
  await expect(send).toBeDisabled();
  await page.getByLabel('Why').fill('E2E opening balances sorted');
  await shot(page, 'transfer');
  await send.click();
  await expect(title).toBeVisible();
  await expect(main.getByText('Balance transfer').first()).toBeVisible();
  await expect(main.getByText(/E2E opening balances sorted/).first()).toBeVisible();
  await takeOut();
  await page.goto(putInUrl);
  await takeOut();

  // What an account counts as.
  await page.goto('/finance/accounts');
  await main.getByRole('link', { name: /^3000 / }).click();
  const kind = page.getByLabel('In the cash flow');
  await expect(kind).toHaveValue('');
  await expect(kind.locator('option', { hasText: 'Counts as cash' })).toHaveCount(0);
  for (const value of ['operating', '']) {
    await kind.selectOption(value);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      main
        .getByRole('listitem')
        .filter({
          hasText: value ? 'Cash flow: Financing → Operating' : 'Cash flow: Operating → Financing',
        })
        .first(),
    ).toBeVisible();
  }
  await shot(page, 'account-cash-flow');
  // Always cash: nothing to choose.
  await main.getByRole('link', { name: /^1100 / }).click();
  await expect(main.getByText('Counts as cash')).toBeVisible();
  await expect(kind).toHaveCount(0);
});
