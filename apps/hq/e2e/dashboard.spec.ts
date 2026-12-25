import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import path from 'node:path';
import pg from 'pg';
import { ownerUrl, purgeLocations } from './purge';

// HQ's dashboard at venues of the test's own (removed again with their books). Their time zone is chosen so that it is a
// little past 14:00 there whenever this runs: there is a "today so far" and an evening last week that must not count.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const NOW_HOUR = 14;
const DAY = 86_400_000;

/** Pictures for docs/design/01 HQ Portal + Relay: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (!dir) return;
  await page.mouse.move(700, 80);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

/** As the schema owner, triggers off: a sale cannot be dated back otherwise. */
async function asOwner(work: (q: pg.Client) => Promise<void>) {
  const client = new pg.Client({ connectionString: ownerUrl() });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('set local session_replication_role = replica');
    await work(client);
    await client.query('commit');
  } finally {
    await client.end();
  }
}

async function setUp(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (method: 'get' | 'post' | 'put', url: string, data?: object) => {
    const r = await request[method](`${API}${url}`, { headers, ...(data ? { data } : {}) });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const ahead = NOW_HOUR - new Date().getUTCHours();
  const timezone = `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
  const { locations } = await call('get', '/locations');
  const businessId = locations[0].businessId as string;
  const venue = async (name: string) =>
    (await call('post', '/locations', { businessId, name, timezone })).id as string;
  /** The venue's trading day `back` days ago, and a moment on it. */
  const dayAt = (back: number) =>
    new Date(Date.now() + ahead * 3_600_000 - back * DAY).toISOString().slice(0, 10);
  const moment = (back: number, hour: number, minute = 0) =>
    new Date(
      Date.parse(`${dayAt(back)}T00:00:00Z`) + (hour - ahead) * 3_600_000 + minute * 60_000,
    ).toISOString();
  return { call, businessId, venue, dayAt, moment };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

async function choose(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Location' }).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Location' })).toContainText(name);
}

const fitsTheScreen = (page: Page) =>
  page
    .getByRole('main')
    // Every card ends where the page's margin starts, too.
    .evaluate(
      (m) =>
        m.scrollWidth <= m.clientWidth &&
        document.body.scrollWidth <= innerWidth &&
        [...m.querySelectorAll('.border.bg-surface')].every(
          (c) => c.getBoundingClientRect().right <= innerWidth - 15,
        ),
    );

test('the dashboard: today against last week up to now, the Relay, low stock, and a phone', async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  // A retry must not meet what a timed-out run left behind.
  const RIVERSIDE = testInfo.retry ? `Riverside ${testInfo.retry + 1}` : 'Riverside';
  const s = await setUp(request);
  const ids: string[] = [];
  try {
    const riverside = await s.venue(RIVERSIDE);
    ids.push(riverside);
    const soho = await s.venue('Soho');
    ids.push(soho);
    const brixton = await s.venue('Brixton');
    ids.push(brixton);

    const menu = await s.call('get', `/locations/${riverside}/menu`);
    const items = menu.categories.flatMap((c: { items: object[] }) => c.items) as {
      id: string;
      name: string;
      modifierGroups: { minSelect: number }[];
    }[];
    const plain = (name: string) => {
      const item = items.find(
        (i) => i.name === name && i.modifierGroups.every((g) => g.minSelect === 0),
      );
      expect(item, name).toBeTruthy();
      return item!.id;
    };
    const [pizza, bass, burrata, tiramisu, water] = [
      'Pizza Margherita',
      'Grilled sea bass',
      'Burrata',
      'Tiramisu',
      'San Pellegrino',
    ].map(plain) as [string, string, string, string, string];

    // Bills: [days ago, hour, covers, pizzas, sea bass, burrata, tiramisu, water].
    const bills: number[][] = [
      [0, 8, 3, 0, 0, 0, 2, 4],
      [0, 10, 6, 2, 0, 1, 2, 4],
      [0, 11, 9, 4, 1, 3, 3, 5],
      [0, 12, 26, 11, 6, 7, 7, 14],
      [0, 13, 31, 14, 7, 8, 8, 16],
      [7, 9, 4, 0, 0, 1, 2, 4],
      [7, 11, 8, 3, 1, 2, 3, 6],
      [7, 12, 23, 9, 5, 7, 6, 12],
      [7, 13, 27, 12, 6, 8, 7, 14],
      [7, 16, 7, 3, 1, 2, 2, 5],
      [7, 18, 22, 9, 5, 7, 6, 12],
      [7, 19, 31, 13, 8, 9, 9, 18],
      [7, 20, 30, 12, 8, 9, 8, 16],
      [7, 21, 14, 5, 3, 4, 4, 9],
      ...[14, 13, 12, 11, 10, 9, 8, 6, 5, 4, 3, 2, 1].map((back, i) => {
        const n = 30 + i * 2 + (i % 3) * 9;
        return [back, 19, n * 2, n, Math.round(n / 2), Math.round(n / 2), n, n];
      }),
    ];
    const paid: { id: string; day: string; at: string }[] = [];
    for (const [back, hour, covers, ...sold] of bills as [number, number, number, ...number[]][]) {
      let order = await s.call('post', '/orders', {
        locationId: riverside,
        type: 'takeaway',
        covers: Math.min(covers, 99),
      });
      for (const [i, menuItemId] of [pizza, bass, burrata, tiramisu, water].entries())
        if (sold[i])
          order = await s.call('post', `/orders/${order.id}/lines`, {
            menuItemId,
            quantity: Math.min(sold[i], 99),
            course: 1,
          });
      order = (await s.call('post', `/orders/${order.id}/send`, { version: order.version })).order;
      await s.call('post', `/orders/${order.id}/payments`, {
        method: 'card',
        amountMinor: order.totalMinor,
        tipMinor: 0,
      });
      paid.push({ id: order.id, day: s.dayAt(back), at: s.moment(back, hour) });
    }
    for (let n = 1; n <= 12; n++) {
      const table = await s.call('post', `/locations/${riverside}/tables`, {
        name: `${n}`,
        area: 'Main',
        seats: 4,
      });
      if (n <= 7)
        await s.call('post', '/orders', {
          locationId: riverside,
          type: 'dine_in',
          tableId: table.id,
          covers: 2,
        });
    }
    const low: { name: string; id: string }[] = [];
    const relay = async (q: pg.Client, location: string, seen: string, queued: number) => {
      const { rows } = await q.query<{ id: string }>(
        `insert into devices (org_id, business_id, location_id, name, kind, token_hash, last_seen_at)
         select org_id, business_id, id, 'Relay', 'relay', 'e2e-relay-' || id, $2 from locations where id = $1
         returning id`,
        [location, seen],
      );
      await q.query(
        `insert into relay_streams (device_id, org_id, location_id, last_batch_at, queue_pending)
         select id, org_id, location_id, $2, $3 from devices where id = $1`,
        [rows[0]!.id, seen, queued],
      );
      for (let i = 0; i < 4; i++)
        await q.query(
          `insert into devices (org_id, business_id, location_id, name, kind, token_hash)
           select org_id, business_id, location_id, 'Tablet', 'terminal', $2 from devices where id = $1`,
          [rows[0]!.id, `e2e-tablet-${rows[0]!.id}-${i}`],
        );
    };
    await asOwner(async (q) => {
      for (const p of paid) {
        await q.query(
          'update orders set trading_day = $2, opened_at = $3, closed_at = $3 where id = $1',
          [p.id, p.day, p.at],
        );
        await q.query(
          `update journal_entries set entry_date = $2 where source_type = 'order' and source_id = $1`,
          [p.id, p.day],
        );
      }
      await q.query('delete from daily_sales_rollups where location_id = $1', [riverside]);
      const { rows } = await q.query<{ id: string; name: string }>(
        `select i.id, i.name from stock_items i where i.business_id = $1 and i.is_active
           and not i.is_prepared and i.par_milli > 0
           and exists (select 1 from supplier_items s where s.stock_item_id = i.id)
         order by i.name limit 3`,
        [s.businessId],
      );
      low.push(...rows);
      expect(low).toHaveLength(3);
      for (const [i, item] of low.entries())
        await q.query(
          `insert into stock_levels (org_id, business_id, location_id, stock_item_id, qty_milli)
           select org_id, business_id, $2, id, (par_milli * $3::int) / 10 from stock_items where id = $1`,
          [item.id, riverside, 1 + i * 3],
        );
      await relay(q, riverside, new Date().toISOString(), 0);
      await relay(q, soho, new Date(Date.now() - 2 * 3_600_000).toISOString(), 38);
      await relay(q, brixton, new Date().toISOString(), 6);
    });

    await page.setViewportSize({ width: 1440, height: 1080 });
    await signIn(page);
    await choose(page, RIVERSIDE);
    const main = page.getByRole('main');
    await expect(main).toContainText('trading since 08:00');

    // The figures are the sales report's for the day; the evening of a week ago does not count yet.
    const report = (day: string) =>
      s.call(
        'get',
        `/businesses/${s.businessId}/sales-summary?from=${day}&to=${day}&locationId=${riverside}`,
      );
    const today = (await report(s.dayAt(0))).current;
    const lastWeek = (await report(s.dayAt(7))).current;
    const usd = (minor: number) =>
      (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    const net = page.getByTestId('net-sales');
    await expect(net).toContainText(usd(today.netMinor));
    const soFar = (lastWeek.byHour as { hour: number; netMinor: number }[])
      .filter((h) => h.hour < NOW_HOUR)
      .reduce((t, h) => t + h.netMinor, 0);
    expect(soFar).toBeLessThan(lastWeek.netMinor / 2);
    const change = ((today.netMinor - soFar) * 100) / soFar;
    expect(change).toBeGreaterThan(0);
    await expect(net).toContainText(`+${change.toFixed(1)}%`);
    await expect(net).toContainText('vs last');
    await expect(page.getByTestId('covers')).toContainText(String(today.totals.covers));
    await expect(page.getByTestId('average-bill')).toContainText(usd(today.averageOrderMinor));
    await expect(page.getByTestId('open-tables')).toContainText('7 of 12');
    await expect(main).toContainText(/Compared with last \w+day, up to 14:\d\d\./);
    await expect(main).toContainText(/Now 14:\d\d/);
    await expect(main.getByRole('row', { name: /Pizza Margherita/ })).toBeVisible();
    await expect(page.getByTestId('relay-row').filter({ hasText: RIVERSIDE })).toContainText(
      'Synced',
    );
    await expect(page.getByTestId('relay-row').filter({ hasText: 'Soho' })).toContainText(
      'Trading locally · 38 queued',
    );
    await expect(page.getByTestId('low-stock-row').first()).toContainText(low[0]!.name);
    await expect(main.getByText('Getting started')).toHaveCount(0);
    if (process.env.SIDEBAR_SHOTS) await page.setViewportSize({ width: 1440, height: 1130 });
    await shot(page, 'dashboard-built');

    // The report opened from here shows the same number.
    await main.getByRole('link', { name: 'Sales report' }).click();
    await expect(page.getByRole('heading', { name: 'Sales summary' })).toBeVisible();
    await expect(page.getByRole('main')).toContainText(usd(today.netMinor));
    await page.goBack();

    // A week, then days of one's own.
    await page.getByRole('tab', { name: 'Week' }).click();
    await expect(net).toContainText('vs the week before');
    await page.getByRole('tab', { name: 'Custom' }).click();
    await page.getByLabel('From', { exact: true }).fill(s.dayAt(7));
    await page.getByLabel('To', { exact: true }).fill(s.dayAt(7));
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(net).toContainText(usd(lastWeek.netMinor)); // a day gone by counts whole
    await page.getByRole('tab', { name: 'Today' }).click();
    await expect(net).toContainText(usd(today.netMinor));

    // Reorder starts an order with what is missing.
    await main.getByRole('link', { name: `Reorder ${low[0]!.name}` }).click();
    await expect(page.getByRole('heading', { name: 'New purchase order' })).toBeVisible();
    await expect(page.getByLabel('Stock item')).toHaveValue(low[0]!.id);
    await page.goBack();

    // A phone: everything fits, nothing to scroll sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(net).toBeVisible();
    await expect.poll(() => fitsTheScreen(page)).toBe(true);
    if (process.env.SIDEBAR_SHOTS) {
      await page.setViewportSize({ width: 390, height: 2100 });
      await shot(page, 'dashboard-phone');
    }
    await page.setViewportSize({ width: 1440, height: 1080 });

    // The Relay goes quiet: figures as of its last sync, and compared up to then.
    await asOwner(async (q) => {
      const at = s.moment(0, 12, 30);
      await q.query(
        `update devices set last_seen_at = $2 where location_id = $1 and kind = 'relay'`,
        [riverside, at],
      );
      await q.query('update relay_streams set last_batch_at = $2 where location_id = $1', [
        riverside,
        at,
      ]);
    });
    await page.reload();
    await expect(main.getByRole('status')).toContainText(`${RIVERSIDE}’s Relay is offline.`);
    await expect(main.getByRole('status')).toContainText('Last synced today at 12:30');
    await expect(main).toContainText('up to 12:30, when the Relay last synced');
    await shot(page, 'dashboard-offline');
  } finally {
    await purgeLocations(ids);
  }
});

test('a new venue sees what is left to set up, and a closed day says so', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const s = await setUp(request);
  const ids: string[] = [];
  try {
    const name = `Harbour Kiosk ${Date.now().toString(36)}`;
    const id = await s.venue(name);
    ids.push(id);
    await page.setViewportSize({ width: 1440, height: 1080 });
    await signIn(page);
    await choose(page, name);
    const main = page.getByRole('main');
    await expect(main.getByText('Getting started')).toBeVisible();
    await expect(main).toContainText('No sales yet');
    await expect(page.getByTestId('net-sales')).toContainText('$0.00');
    const step = (key: string) => main.locator(`[data-step="${key}"]`);
    await expect(step('menu').getByLabel('Done')).toBeVisible();
    await expect(step('tables')).toContainText('optional');
    await expect(step('terminal').getByRole('link', { name: 'Pair a terminal' })).toHaveAttribute(
      'href',
      '/devices',
    );
    await expect(step('sale').getByLabel('To do')).toBeVisible();
    await shot(page, 'dashboard-new');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => fitsTheScreen(page)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1080 });

    // A first sale long ago: setup is over. Its opening hours leave today out.
    const menu = await s.call('get', `/locations/${id}/menu`);
    const item = menu.categories
      .flatMap((c: { items: object[] }) => c.items)
      .find((i: { name: string }) => i.name === 'Tiramisu');
    let order = await s.call('post', '/orders', { locationId: id, type: 'takeaway', covers: 1 });
    order = await s.call('post', `/orders/${order.id}/lines`, { menuItemId: item.id, course: 1 });
    order = (await s.call('post', `/orders/${order.id}/send`, { version: order.version })).order;
    await s.call('post', `/orders/${order.id}/payments`, {
      method: 'card',
      amountMinor: order.totalMinor,
      tipMinor: 0,
    });
    await asOwner(async (q) => {
      await q.query(
        'update orders set trading_day = $2, opened_at = $3, closed_at = $3 where id = $1',
        [order.id, s.dayAt(20), s.moment(20, 12)],
      );
      await q.query(`update journal_entries set entry_date = $2 where source_id = $1`, [
        order.id,
        s.dayAt(20),
      ]);
      await q.query('delete from daily_sales_rollups where location_id = $1', [id]);
    });
    await s.call('put', `/locations/${id}/storefront`, {
      slug: `kiosk-${Date.now().toString(36)}`,
      displayName: 'Harbour Kiosk',
    });
    const tomorrow = new Date(`${s.dayAt(-1)}T00:00:00Z`);
    await s.call('put', `/locations/${id}/storefront/hours`, {
      weekly: [{ weekday: tomorrow.getUTCDay(), opensMinute: 720, closesMinute: 1320 }],
      closedDays: [],
    });
    await page.reload();
    await expect(main.getByText('Closed today', { exact: true })).toBeVisible();
    const next = tomorrow.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    await expect(main).toContainText(`you open next on ${next} at 12:00.`);
    await expect(main.getByText('Getting started')).toHaveCount(0);
    await shot(page, 'dashboard-closed');
  } finally {
    await purgeLocations(ids);
  }
});
