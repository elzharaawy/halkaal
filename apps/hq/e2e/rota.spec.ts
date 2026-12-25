import { expect, test } from '@playwright/test';
import { purgeRota } from './purge';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 6 slice 5: the owner plans Marco's shift today on the rota and publishes it; Marco sees it under "My week" on
// the terminal's clock. The shifts the test planned are removed again afterwards, even when it fails.
let started = new Date();
let locationId: string | null = null;
test.afterEach(async () => {
  if (locationId) await purgeRota(locationId, started);
  locationId = null;
});

test('plan and publish a shift in HQ, seen on the terminal', async ({ page, request }) => {
  test.setTimeout(90_000);
  started = new Date();
  const device = { 'x-device-token': TERMINAL_TOKEN };
  const me = await (await request.get(`${API}/terminal/device`, { headers: device })).json();
  locationId = me.locationId as string;
  const { staff } = await (await request.get(`${API}/terminal/staff`, { headers: device })).json();
  const marco = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  const pin = await (
    await request.post(`${API}/auth/pin-login`, {
      headers: device,
      data: { membershipId: marco.membershipId, pin: '1234' },
    })
  ).json();
  const clock = await (
    await request.get(`${API}/terminal/clock`, {
      headers: { ...device, authorization: `Bearer ${pin.accessToken}` },
    })
  ).json();
  const today: string = clock.tradingDay;
  const before = (clock.week ?? []).length as number;
  const label = new Date(`${today}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  const picker = page.getByRole('combobox', { name: 'Location' });
  if ((await picker.count()) > 0 && !(await picker.innerText()).includes('Camden High St')) {
    await picker.click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name: 'Camden High St', exact: true }).click(),
    ]);
  }

  await page.goto(`/rota?week=${today}`);
  await expect(page.getByRole('heading', { name: /^Rota: / })).toBeVisible();
  await page.getByRole('button', { name: `Add a shift for Marco Rossi on ${label}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Add shift' });
  await dialog.getByLabel('Start').fill('06:00');
  await dialog.getByLabel('End').fill('08:00');
  await dialog.getByRole('button', { name: 'Add shift' }).click();
  await expect(dialog).toBeHidden();
  const chip = page.getByRole('button', { name: /^Marco Rossi 06:00–08:00 .*\(not published\)$/ });
  await expect(chip).toBeVisible();
  await page.getByRole('button', { name: /^Publish/ }).click();
  await expect(page.getByRole('status')).toContainText('staff see them on the terminal');
  await expect(page.getByRole('button', { name: /^Marco Rossi 06:00–08:00 / })).not.toContainText(
    'draft',
  );

  // Marco on the terminal: the shift is in "My week".
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your PIN' }).focus();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Clock in / out' }).click();
  const week = page.getByRole('list', { name: 'My week' }).getByRole('listitem');
  await expect(week).toHaveCount(before + 1);
  await expect(week.filter({ hasText: 'Today' }).first()).toBeVisible();
});
