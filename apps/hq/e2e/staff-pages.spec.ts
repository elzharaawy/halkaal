import { expect, test, type Page } from '@playwright/test';
import { tradingDay } from '@tably/domain';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { DEFAULT_LOOK, lookCookie, type Look } from '../app/lib/look';
import { ownerUrl, purgeRota } from './purge';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const SHOTS = process.env.STAFF_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
  );
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

async function wear(page: Page, look: Partial<Look>) {
  const [name, value] = lookCookie({ ...DEFAULT_LOOK, ...look }, false)
    .split(';')[0]!
    .split('=') as [string, string];
  await page.context().addCookies([{ name, value, url: new URL(page.url()).origin }]);
}

async function asOwner<T>(work: (q: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl() });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('set local session_replication_role = replica');
    const out = await work(client);
    await client.query('commit');
    return out;
  } finally {
    await client.end();
  }
}

test('staff list & details: tiles, filters, navigation, Manage, Change, dark & narrow views', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const login = await request.post(`${API}/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const { locations } = await (await request.get(`${API}/locations`, { headers })).json();
  const venue =
    locations.find((l: { name: string }) => l.name === 'Camden High St') ?? locations[0];

  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);

  const picker = page.getByRole('combobox', { name: 'Location' });
  if ((await picker.count()) > 0 && !(await picker.innerText()).includes(venue.name)) {
    await picker.click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
      page.getByRole('option', { name: venue.name, exact: true }).click(),
    ]);
  }

  await page.goto('/staff');
  await expect(page.getByRole('heading', { name: 'Staff', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Staff', level: 2 })).toBeVisible();
  await expect(page.getByText('Total staff', { exact: true })).toBeVisible();
  await expect(page.getByText('On shift now', { exact: true })).toBeVisible();
  await expect(page.getByText('On leave today', { exact: true })).toBeVisible();
  await expect(page.getByText('Open shifts this week', { exact: true })).toBeVisible();

  const table = page.getByRole('table', { name: 'Staff' });
  await expect(table.getByRole('row').filter({ hasText: 'Marco Rossi' })).toBeVisible();
  await shot(page, 'staff-list');

  // Search filter
  const search = page.getByPlaceholder('Search staff');
  await search.fill('Marco');
  await expect(table.getByRole('row').filter({ hasText: 'Marco Rossi' })).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: 'Ana Costa' })).toHaveCount(0);
  await search.fill('');

  // Status filter tabs
  await page.getByRole('tab', { name: /^Off duty/ }).click();
  await expect(table.getByRole('row').filter({ hasText: 'Marco Rossi' })).toBeVisible();
  await page.getByRole('tab', { name: /^All/ }).click();

  // Job role filter
  await page.getByRole('combobox', { name: 'Filter by job role' }).click();
  await page.getByRole('option', { name: 'Server', exact: true }).click();
  await expect(table.getByRole('row').filter({ hasText: 'Marco Rossi' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Filter by job role' }).click();
  await page.getByRole('option', { name: 'All job roles', exact: true }).click();

  // Eye opens /staff/:membershipId
  await page.getByRole('link', { name: 'View Marco Rossi' }).click();
  await expect(page.getByRole('heading', { name: 'Marco Rossi' })).toBeVisible();
  await expect(page.getByText('Back to staff')).toBeVisible();
  await expect(page.getByText('Sign-in', { exact: true })).toBeVisible();
  await expect(page.getByText('Employment', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Job roles & pay' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Leave' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'This week' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Shifts' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
  await shot(page, 'staff-details');

  // Manage drawer opens
  await page.getByRole('button', { name: 'Manage' }).click();
  await expect(page.getByRole('dialog', { name: 'Marco Rossi' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Dark theme & narrow viewport checks
  await wear(page, { mode: 'dark' });
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Marco Rossi' })).toBeVisible();
  const hasOverflowDetails = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasOverflowDetails).toBe(false);

  // Change -> /staff/:membershipId/pay
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('link', { name: 'Change' }).click();
  await expect(page).toHaveURL(/\/staff\/[^/]+\/pay$/);

  await wear(page, { mode: 'light' });
  await page.goto('/staff');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Staff', level: 2 })).toBeVisible();
  // The table scrolls in its card, never the page; the name opens the person without scrolling to the eye.
  const hasOverflowList = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasOverflowList).toBe(false);
  await table.getByRole('link', { name: 'Marco Rossi', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Marco Rossi' })).toBeVisible();
});

test('Relay behind: shows notice and avoids false Not in yet or late', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const login = await request.post(`${API}/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const me = await (await request.get(`${API}/me`, { headers })).json();
  const { locations } = await (await request.get(`${API}/locations`, { headers })).json();
  const venue =
    locations.find((l: { name: string }) => l.name === 'Camden High St') ?? locations[0];
  const { staff } = await (
    await request.get(`${API}/staff?locationId=${venue.id}`, { headers })
  ).json();
  const marco = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  const { jobRoles } = await (
    await request.get(`${API}/businesses/${venue.businessId}/job-roles`, { headers })
  ).json();
  const serverRole = jobRoles.find((r: { name: string }) => r.name === 'Server') ?? jobRoles[0];

  const relayId = randomUUID();
  const started = new Date();
  const now = new Date();
  const today = tradingDay(now, venue.timezone, venue.dayRolloverHour ?? 0);
  const shiftStart = new Date(now.getTime() - 20 * 60_000);
  const shiftEnd = new Date(now.getTime() + 4 * 3600_000);

  // Create and publish a started shift for Marco
  const created = await request.post(`${API}/locations/${venue.id}/rota-shifts`, {
    headers,
    data: {
      membershipId: marco.membershipId,
      jobRoleId: serverRole.id,
      tradingDay: today,
      startsAt: shiftStart.toISOString(),
      endsAt: shiftEnd.toISOString(),
      breakMinutes: 0,
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const pub = await request.post(`${API}/locations/${venue.id}/rota/publish`, {
    headers,
    data: { week: today },
  });
  expect(pub.ok(), await pub.text()).toBe(true);

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);
    const picker = page.getByRole('combobox', { name: 'Location' });
    if ((await picker.count()) > 0 && !(await picker.innerText()).includes(venue.name)) {
      await picker.click();
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
        page.getByRole('option', { name: venue.name, exact: true }).click(),
      ]);
    }

    // Without behind Relay: Marco shows Not in yet + late
    await page.goto('/staff');
    const row = page
      .getByRole('table', { name: 'Staff' })
      .getByRole('row')
      .filter({ hasText: 'Marco Rossi' });
    await expect(row).toContainText('Not in yet');
    await expect(row).toContainText('min late');

    // Insert a stale Relay -> banner appears, no false Not in yet or late
    await asOwner(async (q) => {
      await q.query(
        `insert into devices (id, org_id, business_id, location_id, name, kind, token_hash, last_seen_at)
         values ($4, $1, $2, $3, 'E2E Stale Relay', 'relay', $5, now() - interval '15 minutes')`,
        [me.organisation.id, venue.businessId, venue.id, relayId, randomUUID()],
      );
    });

    await page.reload();
    await expect(page.getByText(/has not synced since/i)).toBeVisible();
    await expect(row).toContainText('Off duty');
    await expect(row).not.toContainText('Not in yet');
    await expect(row).not.toContainText('min late');

    await page.getByRole('link', { name: 'View Marco Rossi' }).click();
    await expect(page.getByText(/has not synced since/i)).toBeVisible();
    await expect(page.getByText('Not in yet')).toHaveCount(0);
  } finally {
    await asOwner(async (q) => {
      await q.query('delete from devices where id = $1', [relayId]);
    });
    await purgeRota(venue.id, started);
  }
});
