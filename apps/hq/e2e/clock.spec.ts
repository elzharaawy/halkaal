import { expect, test } from '@playwright/test';
import path from 'node:path';
import { purgeTime } from './purge';

const API = process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 6 slice 2: Marco clocks in on the terminal as a server, takes a break, and HQ shows him on now; then he clocks
// out. The time is removed again at the end, even when the test fails.
let started = new Date();
let marcoId: string | null = null;
// After each attempt, also one that timed out (a finally block would not run then): Marco's time is removed.
test.afterEach(async () => {
  if (marcoId) await purgeTime(marcoId, started);
});

test('clock in and out on the terminal, seen in HQ', async ({ page, request }) => {
  test.setTimeout(90_000);
  started = new Date();
  const staff = await (
    await request.get(`${API}/api/v1/terminal/staff`, {
      headers: { 'x-device-token': TERMINAL_TOKEN },
    })
  ).json();
  const marco = staff.staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  marcoId = marco.membershipId;
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your PIN' }).focus();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Clock in / out' }).click();
  await expect(page.getByRole('heading', { name: 'Marco, you are not clocked in' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Server' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: /^Clock in at / }).click();
  await expect(page.getByRole('heading', { name: /^Clocked in since / })).toBeVisible();
  await page.getByRole('button', { name: 'Start break' }).click();
  await expect(page.getByRole('heading', { name: /^On a break since / })).toBeVisible();

  const hq = await page.context().newPage();
  await hq.setViewportSize({ width: 1440, height: 900 });
  await hq.goto('/login');
  await hq.getByLabel('Email').fill(OWNER.email);
  await hq.getByLabel('Password').fill(OWNER.password);
  await hq.getByRole('button', { name: 'Sign in' }).click();
  await expect(hq.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  // HQ on the terminal's location, Camden High St (with one location there is no picker: it is the one).
  const picker = hq.getByRole('combobox', { name: 'Location' });
  if ((await picker.count()) > 0 && !(await picker.innerText()).includes('Camden High St')) {
    await picker.click();
    await Promise.all([
      hq.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      hq.getByRole('option', { name: 'Camden High St', exact: true }).click(),
    ]);
  }
  // The sign-in screen says who is on shift.
  const till = await page.context().newPage();
  await till.setViewportSize({ width: 1194, height: 834 });
  await till.goto(TERMINAL);
  await expect(till.getByRole('button', { name: /Marco Rossi/ })).toContainText('On shift');
  await expect(till.getByRole('button', { name: /Ana Costa/ })).not.toContainText('On shift');
  if (process.env.SIDEBAR_SHOTS)
    await till.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'terminal-on-shift.png') });
  await till.close();
  await hq.goto('/staff');
  const row = hq
    .getByRole('table', { name: 'On now' })
    .getByRole('row')
    .filter({ hasText: 'Marco Rossi' });
  await expect(row).toContainText('Server');
  await expect(row).toContainText('On a break');
  await hq.close();

  await page.getByRole('button', { name: 'End break' }).click();
  await page.getByRole('button', { name: 'Clock out' }).click();
  await expect(page.getByRole('heading', { name: 'Marco, you are not clocked in' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Today' }).getByRole('listitem')).not.toHaveCount(0);
});
