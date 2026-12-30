import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { ownerUrl } from './purge';

// HQ's bell and its page. What each kind says and who sees it: apps/api/test/notifications.test.ts.

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;

/** Pictures for docs/design/14 update design: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (!dir) return;
  const dark = (on: boolean) =>
    page.evaluate((on) => document.documentElement.classList.toggle('dark', on), on);
  for (const on of [false, true]) {
    await dark(on);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(dir, `built-${name}${on ? '-dark' : ''}.png`) });
  }
  await dark(false);
};

/** As the schema owner, triggers off: only ever rows named `E2E `, or the ids a test made. */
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

interface Place {
  org: string;
  businessId: string;
  id: string;
  basil: string;
}
let camden: Place;
let began: { org: Date; member: Date; id: string } | null = null;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  const login = await (await page.request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const { locations } = await (await page.request.get(`${API}/locations`, { headers })).json();
  const venue = locations.find((l: { name: string }) => l.name === 'Camden High St');
  camden = {
    org: login.orgId,
    businessId: venue.businessId,
    id: venue.id,
    basil: randomUUID(),
  };
  // An item that is short: one that has been filled up again is new to nobody.
  await asOwner(async (q) => {
    await q.query(
      `insert into stock_items (id, org_id, business_id, name, category, base_unit, par_milli)
       values ($1, $2, $3, 'E2E basil', 'food', 'g', 500000)`,
      [camden.basil, camden.org, camden.businessId],
    );
    await q.query(
      `insert into stock_levels (org_id, business_id, location_id, stock_item_id, qty_milli, value_minor)
       values ($1, $2, $3, $4, 180000, 0)`,
      [camden.org, camden.businessId, camden.id, camden.basil],
    );
  });
  // Notifications began when this database was made, maybe a minute ago: for the test, two days ago (put back after it).
  began = await asOwner(async (q) => {
    const { rows } = await q.query<{ org: Date; member: Date; id: string }>(
      `select o.notifications_from as org, m.created_at as member, m.id from memberships m join users u on u.id = m.user_id
       join organisations o on o.id = m.org_id where u.email = $1 and o.id = $2`,
      [OWNER.email, camden.org],
    );
    await q.query(
      `update organisations set notifications_from = now() - interval '2 days' where id = $1`,
      [camden.org],
    );
    // A tablet an earlier test used does not fall silent in the middle of this one.
    await q.query(
      `update devices set last_seen_at = now() where org_id = $1 and last_seen_at > now() - interval '5 minutes'`,
      [camden.org],
    );
    await q.query(
      `update memberships set created_at = least(created_at, now() - interval '2 days') where id = $1`,
      [rows[0]!.id],
    );
    return rows[0]!;
  });
  // Whatever is there from before was read: the numbers below are this test's own.
  const until = new Date().toISOString();
  await page.request.post(`${API}/me/notifications/read-all`, { headers, data: { until } });
}

/** An event as Tably notes it, this many minutes ago. */
const happened = (
  kind: 'low_stock' | 'device_offline' | 'device_online' | 'printer_problem',
  subject: string,
  data: object,
  minutesAgo = 0,
  subjectId: string = randomUUID(),
) =>
  asOwner((q) =>
    q.query(
      `insert into notification_events (org_id, business_id, location_id, kind, subject_id, subject, data, dedupe_key, at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now() - make_interval(secs => $9))`,
      [
        camden.org,
        camden.businessId,
        camden.id,
        kind,
        subjectId,
        subject,
        data,
        `E2E ${randomUUID()}`,
        minutesAgo * 60,
      ],
    ),
  );
const lowBasil = (minutesAgo = 0) =>
  happened(
    'low_stock',
    'Fresh basil',
    { qtyMilli: 180_000, parMilli: 500_000, unit: 'g' },
    minutesAgo,
    camden.basil,
  );
const printer = (name = 'E2E kitchen printer', minutesAgo = 0) =>
  happened('printer_problem', name, { state: 'paper_out', failed: 2 }, minutesAgo);

/** A debt somebody else asked to write off. The guest is remembered: other tests' requests stay theirs. */
let guests: string[] = [];
async function writeOffAsked() {
  const guest = randomUUID();
  guests.push(guest);
  await asOwner(async (q) => {
    await q.query(
      `insert into customers (id, org_id, business_id, name, consent_on, added_by_name)
       values ($1, $2, $3, 'E2E Nadia', current_date, 'Ana Costa')`,
      [guest, camden.org, camden.businessId],
    );
    await q.query(
      `insert into write_off_requests (id, org_id, business_id, customer_id, amount_minor, reason, owed_minor,
         asked_by_user_id, asked_by_membership_id, asked_by_name, asked_at)
       select gen_random_uuid(), $1, $2, $3, 4250, 'E2E moved away', 4250, m.user_id, m.id, 'Ana Costa', now() - interval '9 minutes'
       from memberships m join users u on u.id = m.user_id where m.org_id = $1 and u.display_name = 'Ana Costa'`,
      [camden.org, camden.businessId, guest],
    );
  });
}

test.afterEach(async () => {
  if (!camden) return;
  await asOwner(async (q) => {
    await q.query(`delete from notification_events where dedupe_key like 'E2E %'`);
    await q.query('delete from write_off_requests where customer_id = any($1)', [guests]);
    await q.query(`delete from customers where id = any($1) and name = 'E2E Nadia'`, [guests]);
    guests = [];
    await q.query('delete from stock_levels where stock_item_id = $1', [camden.basil]);
    await q.query(`delete from stock_items where id = $1 and name = 'E2E basil'`, [camden.basil]);
    if (began) {
      await q.query('update organisations set notifications_from = $1 where id = $2', [
        began.org,
        camden.org,
      ]);
      await q.query('update memberships set created_at = $1 where id = $2', [
        began.member,
        began.id,
      ]);
    }
    began = null;
  });
});

const bell = (page: Page) =>
  page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Notifications' });

test('the bell: a dot when something new comes in, the latest four, and a click that reads one and opens it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1080 });
  await signIn(page);
  await page.reload();
  await expect(bell(page)).toHaveAccessibleName('Notifications');
  await page.waitForTimeout(500); // the page is live

  // By itself, with the 15-second poll.
  // All now, one after the other: whatever an earlier test did, such as a refund, is older than these four.
  await writeOffAsked();
  await printer('E2E kitchen printer');
  await happened('device_offline', 'E2E bar tablet', {
    device: 'terminal',
    lastSeenAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  });
  await happened('device_online', 'E2E till', { device: 'terminal', offlineMs: 720_000 });
  await lowBasil();
  // (The tablet is no device of this location any more, so nobody has to look at it: not new.)
  await expect(bell(page)).toHaveAccessibleName('Notifications, 4 new', { timeout: 25_000 });

  // By keyboard: open, Esc closes and the bell has the focus again.
  await bell(page).focus();
  await page.keyboard.press('Enter');
  const rows = panel(page)
    .getByRole('list', { name: 'Latest notifications' })
    .getByRole('listitem');
  await expect(rows).toHaveCount(4);
  await expect(panel(page).getByText('4 new')).toBeVisible();
  await expect(rows.nth(0)).toContainText('Low stock');
  await expect(rows.nth(0)).toContainText('Fresh basil · 180 g left, par 500 g');
  await expect(rows.nth(0)).toContainText(/just now|1 min ago/);
  await expect(rows.nth(1)).toContainText('Device back online');
  await expect(rows.nth(3)).toContainText('Out of paper · 2 not printed');
  const box = (await panel(page).boundingBox())!;
  expect(Math.round(box.width)).toBe(384);
  await shot(page, 'notifications-popover');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(bell(page)).toBeFocused();

  await bell(page).click();
  await rows.nth(0).getByRole('button').click();
  await expect(page).toHaveURL(new RegExp(`/inventory/${camden.basil}$`));
  await expect(page.getByRole('main').getByText('E2E basil').first()).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect(bell(page)).toHaveAccessibleName('Notifications, 3 new');

  // A request leads to where it is answered. (Its own: one another test had answered is in the list too.)
  await bell(page).click();
  await panel(page).getByRole('link', { name: 'View all notifications' }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Write-off to approve ?, new \$42\.50 · asked by Ana Costa/ })
    .click();
  await expect(page).toHaveURL(/\/reports\/write-offs$/);
  await expect(bell(page)).toHaveAccessibleName('Notifications, 2 new');
});

test('the bell says so when it cannot load, and tries again', async ({ page }) => {
  await signIn(page);
  await page.route('**/notifications/latest', (r) => r.abort());
  await expect(async () => {
    await bell(page).click();
    await expect(panel(page)).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(panel(page).getByRole('alert')).toContainText('Your notifications did not load.');
  await page.unroute('**/notifications/latest');
  await lowBasil();
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page).getByRole('listitem').first()).toContainText('Low stock');
});

test('the page: today and earlier, by type, only the new ones, older ones in pages, all read at once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1080 });
  await signIn(page);
  const main = page.getByRole('main');
  await writeOffAsked();
  await lowBasil(2);
  await printer('E2E kitchen printer', 6);
  await happened('device_online', 'E2E till', { device: 'terminal', offlineMs: 720_000 }, 3);
  // From before notifications began here: not in the list, whatever is in the table.
  await printer('E2E long ago', 60 * 24 * 400);

  await page.goto('/notifications');
  await expect(main.getByText('4 unread')).toBeVisible();
  const today = main.getByRole('region', { name: 'Today' });
  await expect(
    today.getByRole('button', { name: /^Low stock ?, new Fresh basil · 180 g left/ }),
  ).toBeVisible();
  await expect(
    today.getByRole('listitem').filter({ hasText: 'Fresh basil · 180 g left' }),
  ).toContainText(/[23] min ago/);
  await expect(main.getByText('E2E long ago')).toHaveCount(0);
  await shot(page, 'notifications-page');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, 'notifications-page-phone');
  await page.setViewportSize({ width: 1440, height: 1080 });

  await main.getByLabel('Type').selectOption('inventory');
  await expect(page).toHaveURL(/type=inventory/);
  await expect(main.getByRole('listitem').filter({ hasNotText: 'Low stock' })).toHaveCount(0);
  await main.getByLabel('Type').selectOption('');
  await expect(page).not.toHaveURL(/type=inventory/);
  await main.getByRole('link', { name: 'Unread (4)' }).click();
  await expect(page).toHaveURL(/view=unread/);
  await expect(main.getByRole('listitem')).toHaveCount(4);

  // One that comes in while the page is open shows by itself.
  await printer('E2E bar printer');
  await expect(main.getByRole('listitem')).toHaveCount(5, { timeout: 25_000 });

  await main.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(main.getByText('You have read everything')).toBeVisible();
  await expect(bell(page)).toHaveAccessibleName('Notifications');
  await shot(page, 'notifications-empty');

  // Pages: 25 at a time, none twice.
  for (let i = 0; i < 30; i++) await printer(`E2E printer ${i}`);
  await main.getByRole('link', { name: 'All notifications' }).click();
  await expect(main.getByText('E2E printer 29', { exact: false })).toBeVisible();
  await expect(main.getByRole('listitem')).toHaveCount(25);
  await main.getByRole('link', { name: 'Older' }).click();
  await expect(main.getByText('E2E printer 4 ', { exact: false })).toBeVisible();
  await expect(main.getByText('E2E printer 5 ', { exact: false })).toHaveCount(0);
  await main.getByRole('link', { name: 'Newest' }).click();
  await expect(main.getByText('E2E printer 29', { exact: false })).toBeVisible();
});
