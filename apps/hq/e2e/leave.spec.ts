import { expect, test } from '@playwright/test';
import { purgeLeave, purgeRota } from './purge';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 6 slice 6: Marco is on the rota on a day ten days out. The owner gives him paid time off hours, asks for the
// day off for him (the dialog suggests the shift's hours and warns about the clash), approves it, and the rota shows
// the leave with his shift turned into an open shift. Everything the test made is removed again, even when it fails.
let started = new Date();
let cleanup: { membershipId: string; locationId: string } | null = null;
test.afterEach(async () => {
  if (cleanup) {
    await purgeLeave(cleanup.membershipId, started);
    await purgeRota(cleanup.locationId, started);
  }
  cleanup = null;
});

test('leave: ask, approve, and the rota shift becomes an open shift', async ({ page, request }) => {
  test.setTimeout(90_000);
  started = new Date();
  const device = { 'x-device-token': TERMINAL_TOKEN };
  const me = await (await request.get(`${API}/terminal/device`, { headers: device })).json();
  const locationId = me.locationId as string;
  const { staff } = await (await request.get(`${API}/terminal/staff`, { headers: device })).json();
  const marco = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  cleanup = { membershipId: marco.membershipId, locationId };

  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const day = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const rota = await (
    await request.get(`${API}/locations/${locationId}/rota`, { headers, params: { week: day } })
  ).json();
  const person = rota.people.find(
    (p: { membershipId: string }) => p.membershipId === marco.membershipId,
  );
  // 16:00-22:00 UTC is the same day in the venue's time zone (America).
  const planned = await request.post(`${API}/locations/${locationId}/rota-shifts`, {
    headers,
    data: {
      membershipId: marco.membershipId,
      jobRoleId: person?.jobRoleIds?.[0] ?? null,
      startsAt: `${day}T16:00:00.000Z`,
      endsAt: `${day}T22:00:00.000Z`,
      breakMinutes: 0,
    },
  });
  expect(planned.ok(), await planned.text()).toBe(true);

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

  await page.goto('/leave');
  await expect(page.getByRole('heading', { name: 'Leave', exact: true })).toBeVisible();

  // Give Marco some paid time off to take (payroll sets balances).
  await page.getByRole('button', { name: 'Adjust a balance' }).click();
  const adjust = page.getByRole('dialog', { name: 'Adjust a balance' });
  await adjust.getByLabel('Staff').click();
  await page.getByRole('option', { name: 'Marco Rossi' }).click();
  await adjust.getByLabel('Hours (−8 takes 8)').fill('16');
  await adjust.getByLabel('Reason').fill('E2E starting balance');
  await adjust.getByRole('button', { name: 'Save' }).click();
  await expect(adjust).toBeHidden();

  await page.getByRole('button', { name: 'Request leave' }).click();
  const ask = page.getByRole('dialog', { name: 'Request leave' });
  await ask.getByLabel('Staff').click();
  await page.getByRole('option', { name: 'Marco Rossi' }).click();
  await ask.getByLabel('From').fill(day);
  await ask.getByLabel('To').fill(day);
  // The hours come from the rota shift on that day, and the dialog warns that approving opens it up.
  await expect(ask.getByLabel('Hours')).toHaveValue('6.00');
  await expect(ask.getByRole('note')).toContainText('Approving takes them off that shift');
  await ask.getByLabel('Note (optional)').fill('E2E family visit');
  await ask.getByRole('button', { name: 'Send request' }).click();
  await expect(ask).toBeHidden();

  const waiting = page.getByRole('region', { name: 'Waiting for approval' });
  const row = waiting.getByRole('row').filter({ hasText: 'E2E family visit' });
  await expect(row).toContainText('Marco Rossi');
  await expect(row).toContainText('6.00 h');
  await expect(row).toContainText('1 rota shift');
  await row.getByRole('button', { name: "Approve Marco Rossi's leave" }).click();
  await expect(row).toBeHidden();
  await expect(
    page.getByRole('region', { name: 'Approved leave' }).getByRole('row').filter({
      hasText: 'Marco Rossi',
    }),
  ).not.toHaveCount(0);

  // On the rota: the leave on Marco's row, and the shift now an open shift.
  await page.goto(`/rota?week=${day}`);
  const rotaGrid = page.getByRole('table', { name: 'Rota' });
  await expect(
    rotaGrid.getByRole('row').filter({ hasText: 'Marco Rossi' }).getByText('Paid time off'),
  ).toBeVisible();
  const after = await (
    await request.get(`${API}/locations/${locationId}/rota`, { headers, params: { week: day } })
  ).json();
  const onDay = after.shifts.filter((s: { tradingDay: string }) => s.tradingDay === day);
  expect(onDay.some((s: { membershipId: string | null }) => s.membershipId === null)).toBe(true);
  expect(
    onDay.some((s: { membershipId: string | null }) => s.membershipId === marco.membershipId),
  ).toBe(false);
});
