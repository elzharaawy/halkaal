import { expect, test, type Page } from '@playwright/test';
import { purgePeriodLocks, purgeSchedules } from './purge';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const REASON = 'E2E month end check';

async function signIn(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

// Phase 5 slice 8: last month's checklist, its export files, locking it, a manual entry refused in it, and unlocking
// it again. The lock is removed at the end, even when the test fails.
test('finance: lock last month, refuse an entry in it, unlock it', async ({ page }) => {
  const started = new Date();
  await signIn(page);
  try {
    await page.goto('/finance/bank');
    await page.getByRole('main').getByRole('link', { name: 'Month end' }).click();
    await expect(page.getByRole('heading', { name: /^Month end: / })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Checklist' }).getByText('Trial balance is balanced'),
    ).toBeVisible();
    const month = await page.locator('#close-month').inputValue();
    const qbo = await page.request.get(`/finance/export/quickbooks?month=${month}`);
    expect(await qbo.text()).toContain('Journal No,Journal Date,Memo,Account Name,Debits,Credits');
    const lines = await page.request.get(`/finance/export/month-journal?month=${month}`);
    expect(await lines.text()).toContain('Entry,Date,Belongs to,Source');

    await page.getByRole('button', { name: /^Lock / }).click();
    const lock = page.getByRole('dialog', { name: /^Lock / });
    await lock.getByRole('button', { name: /^Lock / }).click();
    await expect(lock).toBeHidden();
    await expect(page.getByText(/^Locked up to /)).toBeVisible();

    // An entry dated in it is refused, and says why.
    await page.goto('/finance/journal/new');
    await page.getByLabel('Posting date').fill(`${month}-15`);
    await page.getByLabel('Reference').fill('E2E locked month');
    await page
      .getByLabel('Account of line 1')
      .selectOption({ label: '6300 Cleaning and supplies' });
    await page.getByLabel('Debit of line 1').fill('1.00');
    await page
      .getByLabel('Account of line 2')
      .selectOption({ label: '1100 Bank checking account' });
    await page.getByLabel('Credit of line 2').fill('1.00');
    await page.getByRole('button', { name: 'Post journal' }).click();
    await expect(page.getByRole('alert')).toContainText('The books are locked up to');

    await page.goto(`/finance/close?month=${month}`);
    await page.getByRole('button', { name: /^Unlock / }).click();
    const unlock = page.getByRole('dialog', { name: /^Unlock / });
    await unlock.getByLabel('Reason').fill(REASON);
    await unlock.getByRole('button', { name: /^Unlock / }).click();
    await expect(unlock).toBeHidden();
    await expect(page.getByRole('list', { name: 'Locks' })).toContainText(REASON);
    await expect(page.getByRole('button', { name: /^Lock / })).toBeVisible();
  } finally {
    await purgePeriodLocks('Olivia Harbour', started);
  }
});

// Scheduling a report from the hub, changing it, and stopping it. Nothing is ever sent: its time does not come.
test('reports: schedule a report, change it, stop it', async ({ page }) => {
  const started = new Date();
  await signIn(page);
  try {
    await page.goto('/reports');
    const list = page.getByRole('list', { name: 'Scheduled reports' });
    const before = await list.getByRole('listitem').count();
    await page.getByRole('button', { name: 'Schedule' }).click();
    const dialog = page.getByRole('dialog', { name: 'Schedule a report' });
    await dialog.getByLabel('Report').selectOption({ label: 'Voids & refunds' });
    await dialog.getByLabel('How often').selectOption('monthly');
    await expect(dialog.getByLabel('Covering')).toHaveValue('last-month');
    // The only person with an address is ticked already. Sending it to nobody is refused.
    const olivia = dialog.getByRole('checkbox', { name: /Olivia Harbour/ });
    await olivia.uncheck();
    await dialog.getByRole('button', { name: 'Save schedule' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Choose who gets it');
    await olivia.check();
    await dialog.getByRole('button', { name: 'Save schedule' }).click();
    await expect(dialog).toBeHidden();
    const row = list.getByRole('listitem').filter({ hasText: 'Voids & refunds' });
    await expect(row).toContainText('Monthly, on the 1st, 11:30 pm · CSV · 1 person');

    await row.getByRole('button').click();
    const change = page.getByRole('dialog', { name: 'Change a schedule' });
    await change.getByLabel('How often').selectOption('weekly');
    await change.getByLabel('On', { exact: true }).selectOption({ label: 'Friday' });
    await change.getByLabel('At', { exact: true }).selectOption({ label: '7:00 am' });
    await change.getByRole('button', { name: 'Save schedule' }).click();
    await expect(change).toBeHidden();
    await expect(row).toContainText('Fridays 7:00 am');

    await row.getByRole('button').click();
    await change.getByRole('button', { name: 'Stop sending' }).click();
    await expect(change).toBeHidden();
    await expect(list.getByRole('listitem')).toHaveCount(before);
  } finally {
    await purgeSchedules('Olivia Harbour', started);
  }
});
