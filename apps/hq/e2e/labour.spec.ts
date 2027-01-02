import { expect, test } from '@playwright/test';
import { purgeJobRoles } from './purge';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const ROLE = `E2E Barback ${Date.now().toString(36)}`;

// Phase 6 slice 1: a job role, a person's rate for it, and a location's labour rules with the warning for a state whose
// overtime rules are not built. The job role and its rate are removed again; the state is put back.
test('staff: job roles, pay rates and labour rules', async ({ page }) => {
  /** Clicks Save and waits for the action's answer (the page posts to itself). */
  const saved = async (click: Promise<void>) => {
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/labour'),
    );
    await click;
    expect((await answer).ok()).toBe(true);
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  try {
    await page.goto('/staff');
    const marco = page
      .getByRole('table', { name: 'Staff' })
      .getByRole('row')
      .filter({ hasText: 'Marco Rossi' });
    await expect(marco).toContainText('Server');
    await expect(marco).toContainText('$12.50 / h');
    await page.getByRole('main').getByRole('link', { name: 'Job roles' }).click();
    await expect(page.getByRole('heading', { name: 'Job roles' })).toBeVisible();
    await page.getByRole('button', { name: 'Add job role' }).click();
    const add = page.getByRole('dialog', { name: 'Add job role' });
    await add.getByLabel('Name').fill(ROLE);
    await add.getByLabel('Default rate per hour').fill('13.25');
    await add.getByRole('button', { name: 'Add job role' }).click();
    await expect(add).toBeHidden();
    await expect(page.getByRole('row').filter({ hasText: ROLE })).toContainText('$13.25 / h');

    await page.goto('/staff');
    await marco.getByRole('link', { name: 'View Marco Rossi' }).click();
    await expect(page.getByRole('heading', { name: 'Marco Rossi' })).toBeVisible();
    await page.getByRole('link', { name: 'Change' }).click();
    await expect(page.getByRole('heading', { name: 'Marco Rossi' })).toBeVisible();
    await page.getByRole('button', { name: 'Add job role' }).click();
    const rate = page.getByRole('dialog', { name: /^Add a job role for/ });
    await rate.getByLabel('Job role').selectOption({ label: ROLE });
    await expect(rate.getByLabel('Rate per hour')).toHaveValue('13.25');
    await rate.getByLabel('Rate per hour').fill('13.75');
    await rate.getByRole('button', { name: 'Save rate' }).click();
    await expect(rate).toBeHidden();
    const rates = page.getByRole('table', { name: 'Job roles and pay rates' });
    await expect(rates.getByRole('row').filter({ hasText: ROLE })).toContainText('$13.75 / h');

    await page.goto('/locations');
    await page
      .getByRole('row')
      .filter({ hasText: 'Camden High St' })
      .getByRole('link', { name: 'Labour rules' })
      .click();
    await expect(page.getByRole('heading', { name: 'Labour rules: Camden High St' })).toBeVisible();
    await expect(page.getByLabel('State')).toHaveValue('NY');
    await expect(page.getByText('has its own overtime rules')).toHaveCount(0);
    // New York's spread-of-hours pay is left to the payroll provider, and HQ says so.
    await expect(
      page.getByText(/New York has a pay rule Tably does not calculate \(spread of hours/),
    ).toBeVisible();
    await page.getByLabel('State').selectOption('CA');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('California has its own overtime rules')).toBeVisible();
    await page.getByLabel('State').selectOption('NY');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('has its own overtime rules')).toHaveCount(0);

    // The labour cost target is the location's own (30% until set), and the rota shows it.
    const labourRules = page.url();
    const target = page.getByLabel('Labour cost target (% of sales)');
    await expect(target).toHaveValue('30');
    await target.fill('28.5');
    // "Saved." from the state above is still showing: wait for this save's own answer.
    await saved(page.getByRole('button', { name: 'Save' }).click());
    await page.goto('/rota');
    await expect(page.getByText('Target 28.5%')).toBeVisible();
    await page.goto(labourRules);
    await page.getByLabel('Labour cost target (% of sales)').fill('30');
    await saved(page.getByRole('button', { name: 'Save' }).click());
  } finally {
    await purgeJobRoles([ROLE]);
  }
});
