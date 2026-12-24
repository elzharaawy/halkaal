import { expect, test } from '@playwright/test';
import { insertTimeEntry, purgePayroll } from './purge';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

// Phase 6 slice 7: a locked pay period with five hours of Marco's (in January 2025, a week no other test uses) goes
// through the pay run screen: the plain CSV downloads, the Gusto file is off ("needs template"), the period is marked
// sent, the provider's results are imported through the column mapping, posted to the books and reversed. The period,
// its time, the run and its entries are removed again, even when the test fails.
let started = new Date();
let cleanup: { periodId: string; entries: string[] } | null = null;
test.afterEach(async () => {
  if (cleanup) await purgePayroll(cleanup.periodId, cleanup.entries, started);
  cleanup = null;
});

test('payroll: CSV out, results in, posted to the books', async ({ page, request }) => {
  test.setTimeout(90_000);
  started = new Date();
  const device = { 'x-device-token': TERMINAL_TOKEN };
  const me = await (await request.get(`${API}/terminal/device`, { headers: device })).json();
  const locationId = me.locationId as string;
  const { staff } = await (await request.get(`${API}/terminal/staff`, { headers: device })).json();
  const marco = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const { locations } = await (await request.get(`${API}/locations`, { headers })).json();
  const businessId = locations.find((l: { id: string }) => l.id === locationId).businessId;

  const payDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const made = await request.post(`${API}/businesses/${businessId}/pay-periods`, {
    headers,
    data: { startsOn: '2025-01-06', endsOn: '2025-01-12', payDate },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const period = await made.json();
  cleanup = { periodId: period.id, entries: [] };
  cleanup.entries.push(
    await insertTimeEntry({
      locationId,
      membershipId: marco.membershipId,
      tradingDay: '2025-01-07',
      clockedInAt: '2025-01-07T15:00:00Z',
      hours: 5,
    }),
  );
  const approved = await request.post(`${API}/locations/${locationId}/timesheets/approve`, {
    headers,
    data: { periodId: period.id, membershipIds: [marco.membershipId] },
  });
  expect(approved.ok(), await approved.text()).toBe(true);
  const locked = await request.post(`${API}/pay-periods/${period.id}/approve`, { headers });
  expect(locked.ok(), await locked.text()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await page.goto('/payroll');
  const row = page.getByRole('row').filter({ hasText: 'Jan 6 – Jan 12' });
  await expect(row).toContainText('Ready to send');
  await row.getByRole('link', { name: 'Jan 6 – Jan 12', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pay run: Jan 6 – Jan 12' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gusto file · needs template' })).toBeDisabled();
  const marcoRow = page.getByRole('table', { name: 'Pay run' }).getByRole('row').filter({
    hasText: 'Marco Rossi',
  });
  await expect(marcoRow).toContainText('5.00');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download CSV' }).click(),
  ]);
  const csv = await (await download.createReadStream()).toArray();
  const text = Buffer.concat(csv).toString('utf8');
  expect(text).toContain('Employee,Tably ID,Location,Regular hours');
  expect(text).toContain(`Marco Rossi,${marco.membershipId}`);

  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page.getByRole('list', { name: 'Pay run steps' })).toContainText(
    'Sent to payroll (done)',
  );

  await page.getByRole('button', { name: 'Import results' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import payroll results' });
  await dialog.getByLabel('Results file').setInputFiles({
    name: 'results.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Employee,Gross pay,Tips,Employee taxes,Net pay,Employer taxes\r\n' +
        'Marco Rossi,"$62.50",0.00,6.25,56.25,4.78\r\n',
    ),
  });
  await expect(dialog.getByRole('status')).toHaveText('1 person found.');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog).toBeHidden();
  await expect(marcoRow).toContainText('$56.25');
  await expect(page.getByRole('note').filter({ hasText: 'Posts on' })).toContainText(
    'Bank −$67.28',
  );

  await page.getByRole('button', { name: 'Post to the books' }).click();
  await expect(page.getByRole('list', { name: 'Pay run steps' })).toContainText('Posted (done)');
  await expect(page.getByRole('link', { name: 'the entry' })).toBeVisible();

  // Reversed with a reason: the run stays on record with its entry and the reversal, the timesheets open again.
  await page.getByRole('button', { name: 'Reverse pay run' }).click();
  const reverse = page.getByRole('dialog', { name: 'Reverse this pay run' });
  await expect(reverse.getByLabel('Reversal date')).toHaveValue(payDate);
  await reverse.getByLabel('Reason').fill('Wrong hours for Marco');
  await reverse.getByRole('button', { name: 'Reverse' }).click();
  await expect(reverse).toBeHidden();
  const history = page.getByRole('region', { name: 'Reversed pay runs' });
  await expect(history).toContainText('Wrong hours for Marco');
  await expect(history).toContainText('reversed by');
  await expect(page.getByRole('list', { name: 'Pay run steps' })).toContainText(
    'Timesheets approved (to do)',
  );
  await history.getByRole('link').first().click();
  await expect(page.getByText('Wages and salaries')).toBeVisible();
});
