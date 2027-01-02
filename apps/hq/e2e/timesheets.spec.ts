import { expect, test } from '@playwright/test';
import { backdateClockIn, purgePayPeriod, purgeTime } from './purge';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 6 slice 4: Marco clocked in hours ago and forgot to clock out. HQ's timesheet shows him still clocked in;
// the owner closes the entry with a reason, and the original time stays on record with who changed it. His time
// (and a pay period the test had to add) is removed again afterwards, even when the test fails.
let started = new Date();
let marcoId: string | null = null;
let addedPeriod: string | null = null;
test.afterEach(async () => {
  if (marcoId) await purgeTime(marcoId, started);
  if (addedPeriod) await purgePayPeriod(addedPeriod, started);
  marcoId = null;
  addedPeriod = null;
});

/** "2026-12-18T16:02" in a time zone, as a datetime-local field takes it. */
function wallTime(at: Date, timeZone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const shiftDay = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

test('close a forgotten clock-in from the timesheet, with a reason kept on record', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  started = new Date();
  const device = { 'x-device-token': TERMINAL_TOKEN };
  const me = await (await request.get(`${API}/terminal/device`, { headers: device })).json();
  const { staff } = await (await request.get(`${API}/terminal/staff`, { headers: device })).json();
  const marco = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  marcoId = marco.membershipId as string;
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
  const camden = locations.find((l: { id: string }) => l.id === me.locationId);
  const timezone: string = camden.timezone;

  // A pay period holding today (the fresh database has none).
  const today = wallTime(new Date(), timezone).slice(0, 10);
  const { periods } = await (
    await request.get(`${API}/businesses/${camden.businessId}/pay-periods`, { headers: owner })
  ).json();
  const current = periods.find(
    (p: { startsOn: string; endsOn: string }) => p.startsOn <= today && today <= p.endsOn,
  );
  expect(current?.status ?? 'open', 'the pay period holding today must be open').toBe('open');
  if (!current) {
    const made = await request.post(`${API}/businesses/${camden.businessId}/pay-periods`, {
      headers: owner,
      data: {
        startsOn: shiftDay(today, -3),
        endsOn: shiftDay(today, 3),
        payDate: shiftDay(today, 7),
      },
    });
    expect(made.status(), await made.text()).toBe(201);
    addedPeriod = (await made.json()).id;
  }

  // Marco clocks in on the terminal; the entry is moved three hours back: he came in this morning.
  const pin = await (
    await request.post(`${API}/auth/pin-login`, {
      headers: device,
      data: { membershipId: marcoId, pin: '1234' },
    })
  ).json();
  const staffHeaders = { ...device, authorization: `Bearer ${pin.accessToken}` };
  const clock = await (
    await request.get(`${API}/terminal/clock`, { headers: staffHeaders })
  ).json();
  const role = clock.jobRoles.find((r: { isDefault: boolean }) => r.isDefault) ?? clock.jobRoles[0];
  const inRes = await request.post(`${API}/terminal/clock-in`, {
    headers: staffHeaders,
    data: { jobRoleId: role?.id ?? null },
  });
  expect(inRes.status(), await inRes.text()).toBe(201);
  const entryId: string = (await inRes.json()).open.entryId;
  await backdateClockIn(entryId, 3, started);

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

  await page.goto('/timesheets');
  await expect(page.getByRole('heading', { name: /^Timesheets: / })).toBeVisible();
  const row = page
    .getByRole('table', { name: 'Timesheets' })
    .getByRole('row')
    .filter({ hasText: 'Marco Rossi' });
  await expect(row).toContainText('Still clocked in');
  await row.getByRole('link', { name: 'Marco Rossi', exact: true }).click();

  const shift = page
    .getByRole('table', { name: 'Shifts' })
    .getByRole('row')
    .filter({ hasText: 'no clock out' });
  await expect(shift).toHaveCount(1);
  await shift.getByRole('button', { name: 'Close' }).click();
  const dialog = page.getByRole('dialog', { name: 'Close this clock-in' });
  const out = new Date(Date.now() - 60 * 60_000);
  await dialog.getByLabel('Clocked out at').fill(wallTime(out, timezone));
  // The reason is required: the form does not go without it.
  await dialog.getByRole('button', { name: 'Close clock-in' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Reason').fill('Forgot to clock out; left after the lunch rush');
  await dialog.getByRole('button', { name: 'Close clock-in' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Saved.');

  const history = page.getByRole('list', { name: 'Changes' });
  await expect(history).toContainText('Applied');
  await expect(history).toContainText('Closed by Olivia Harbour');
  await expect(history).toContainText('no clock out');
  await expect(history).toContainText('Forgot to clock out; left after the lunch rush');
  await expect(page.getByRole('button', { name: 'Correct' })).toHaveCount(1);
});
