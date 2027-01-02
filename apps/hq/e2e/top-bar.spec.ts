import { expect, test, type Page } from '@playwright/test';
import { addDays, tradingDay } from '@tably/domain';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { ownerUrl } from './purge';

// HQ's top bar: the sidebar's button, the search, the trading day, full screen and the account menu.

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;

/** Pictures for docs/design/14 update design: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (!dir) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(dir, `built-${name}.png`) });
  const dark = (on: boolean) =>
    page.evaluate((on) => document.documentElement.classList.toggle('dark', on), on);
  await dark(true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(dir, `built-${name}-dark.png`) });
  await dark(false);
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

/** As the schema owner, triggers off. */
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

interface Venue {
  id: string;
  name: string;
  businessId: string;
  timezone: string;
  dayRolloverHour: number;
}
/** The seeded venue, selected in HQ. */
async function onCamden(page: Page): Promise<Venue & { org: string }> {
  const login = await (await page.request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const { locations } = await (await page.request.get(`${API}/locations`, { headers })).json();
  const venue = (locations as Venue[]).find((l) => l.name === 'Camden High St')!;
  if (locations.length > 1) {
    await page.getByRole('combobox', { name: 'Location' }).click();
    await page.getByRole('option', { name: 'Camden High St', exact: true }).click();
  }
  await expect(page.getByRole('combobox', { name: 'Location' })).toContainText('Camden High St');
  return { ...venue, org: login.orgId };
}

const bar = (page: Page) => page.getByRole('banner');
const panel = (page: Page) => page.getByRole('dialog', { name: 'Search' });
const box = (page: Page) => panel(page).getByRole('combobox');

test('the sidebar collapses to a bar of icons, stays so, and still opens every page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1080 });
  await signIn(page);
  const venue = await onCamden(page);
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
  await expect(sidebar).toHaveCSS('width', '256px');
  await expect(async () => {
    await bar(page).getByRole('button', { name: 'Collapse the sidebar' }).click();
    await expect(sidebar).toHaveCSS('width', '72px', { timeout: 500 });
  }).toPass();

  // The server knows: the page comes from it with the narrow bar already in it.
  const html = await (await page.request.get('/')).text();
  expect(html).toContain('Expand the sidebar');
  await page.reload();
  await expect(sidebar).toHaveCSS('width', '72px');

  // A module opens its pages; a group in it opens in turn; going to a page closes the panel.
  const nav = page.getByRole('navigation', { name: 'Main' });
  const reports = page.getByRole('dialog', { name: 'Reports' });
  await expect(async () => {
    await nav.getByRole('button', { name: 'Reports' }).click();
    await expect(reports).toBeVisible({ timeout: 500 });
  }).toPass();
  await reports.getByRole('button', { name: 'Sales' }).click();
  await expect(reports.getByRole('link', { name: 'Payments' })).toBeVisible();
  await shot(page, 'rail');
  await reports.getByRole('link', { name: 'Payments' }).click();
  await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
  await expect(reports).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Reports' })).toHaveAttribute('data-here', 'true');

  // By keyboard, with its name in a tooltip.
  await nav.getByRole('button', { name: 'Finance' }).focus();
  await expect(page.getByRole('tooltip')).toHaveText('Finance');
  await page.keyboard.press('Enter');
  const finance = page.getByRole('dialog', { name: 'Finance' });
  await expect(finance).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(finance).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Finance' })).toBeFocused();

  // Live counts show as a dot, with the number in words, and come with the poll.
  const device = randomUUID();
  try {
    await asOwner((q) =>
      q.query(
        `insert into devices (id, org_id, business_id, location_id, name, kind, token_hash, last_seen_at)
         values ($4, $1, $2, $3, 'E2E silent tablet', 'terminal', $5, now() - interval '1 hour')`,
        [venue.org, venue.businessId, venue.id, device, randomUUID()],
      ),
    );
    await expect(nav.getByRole('button', { name: /^Devices, \d+ to look at$/ })).toBeVisible({
      timeout: 25_000,
    });
  } finally {
    await asOwner((q) => q.query('delete from devices where id = $1', [device]));
  }

  await bar(page).getByRole('button', { name: 'Expand the sidebar' }).click();
  await expect(sidebar).toHaveCSS('width', '256px');
});

test('one search finds pages, orders, items and customers, and keeps what is typed out of every address', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1080 });
  await signIn(page);
  const venue = await onCamden(page);
  const addresses: string[] = [];
  page.on('request', (r) => addresses.push(decodeURIComponent(r.url())));
  const tag = Date.now().toString(36);
  const ids = { order: randomUUID(), stock: randomUUID(), customer: randomUUID() };
  const names = { stock: `E2E Saffron ${tag}`, customer: `E2E Zelda ${tag}` };
  try {
    await asOwner(async (q) => {
      const own = [venue.org, venue.businessId];
      await q.query(
        `insert into orders (id, org_id, business_id, location_id, order_number, trading_day, type,
           opened_by_membership_id, opened_by_name)
         select $4, $1, $2, $3, 98765, '2026-11-05', 'takeaway', m.id, 'E2E Robin'
         from memberships m where m.org_id = $1 limit 1`,
        [...own, venue.id, ids.order],
      );
      await q.query(
        `insert into stock_items (id, org_id, business_id, name, category, base_unit)
         values ($3, $1, $2, $4, 'food', 'g')`,
        [...own, ids.stock, names.stock],
      );
      await q.query(
        `insert into customers (id, org_id, business_id, name, phone, consent_on, added_by_name)
         values ($3, $1, $2, $4, '(917) 555-0142', '2026-12-01', 'E2E Robin')`,
        [...own, ids.customer, names.customer],
      );
    });

    // One search: the sidebar has none any more.
    await expect(page.getByRole('searchbox', { name: 'Find a page' })).toHaveCount(0);
    const trigger = bar(page).getByRole('button', { name: 'Search orders, items, guests' });
    await expect(trigger).toHaveText(/Ctrl K$/);
    await expect(async () => {
      await page.keyboard.press('Control+k');
      await expect(box(page)).toBeFocused({ timeout: 500 });
    }).toPass();

    // Pages: another word for one, the arrow keys, Enter.
    await box(page).fill('tax');
    const pages = panel(page).getByRole('group', { name: 'Pages' });
    await expect(pages.getByRole('option', { name: /^Sales tax/ })).toContainText('Finance');
    const options = panel(page).getByRole('option');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(options.last()).toHaveAttribute('aria-selected', 'true');
    await box(page).fill('schedule');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Rota' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);

    // An order by its number opens over the page HQ is on.
    await page.keyboard.press('Control+k');
    await expect(box(page)).toHaveValue('');
    await box(page).fill('#98765');
    await expect(
      panel(page).getByRole('group', { name: 'Orders' }).getByRole('option'),
    ).toContainText('Thu, Nov 5 · Camden High St · Takeaway · Open');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/rota\\?.*order=${ids.order}`));
    await expect(page.getByRole('dialog')).toContainText('#98765');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // A stock item and a customer, by the phone number too; the number itself is not shown.
    await page.keyboard.press('Control+k');
    await box(page).fill('saffron');
    await panel(page)
      .getByRole('option', { name: new RegExp(names.stock) })
      .click();
    await expect(page).toHaveURL(new RegExp(`/inventory/${ids.stock}$`));
    await page.keyboard.press('Control+k');
    await box(page).fill('917 555-0142');
    const person = panel(page).getByRole('option', { name: new RegExp(names.customer) });
    await expect(person).toContainText('Phone ends in 0142');
    await shot(page, 'search-customer');
    await person.click();
    await expect(page).toHaveURL(new RegExp(`/customers/${ids.customer}$`));

    // A menu item opens in the menu builder, also when that is the page HQ is on.
    for (const item of ['Margherita', 'Tiramis']) {
      await page.keyboard.press('Control+k');
      await box(page).fill(item);
      await panel(page)
        .getByRole('group', { name: 'Menu items' })
        .getByRole('option')
        .first()
        .click();
      await expect(page.getByRole('region', { name: new RegExp(`^Edit .*${item}`) })).toBeVisible();
    }

    // Nothing found, and an API that does not answer: pages still work.
    await page.keyboard.press('Control+k');
    await expect(box(page)).toHaveValue('');
    await box(page).fill(`zzz${tag}`);
    await expect(panel(page).getByText('Nothing found.')).toBeVisible();
    await page.route('**/search', (r) => r.fulfill({ status: 502, body: '{}' }));
    await box(page).fill('staff');
    await expect(panel(page).getByRole('alert')).toContainText('Only pages are searched');
    await expect(panel(page).getByRole('option').first()).toBeVisible();
    await page.unroute('**/search');
    await panel(page).getByRole('button', { name: 'Try again' }).click();
    await expect(panel(page).getByRole('alert')).toHaveCount(0);
    await box(page).fill('sea');
    await expect(panel(page).getByRole('group', { name: 'Menu items' })).toBeVisible();
    await shot(page, 'search');
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);

    // Not over another dialog.
    await page.goto('/customers');
    const add = page
      .getByRole('main')
      .getByRole('button', { name: /Add|New/ })
      .first();
    await expect(async () => {
      await add.click();
      await expect(page.getByRole('dialog')).toBeVisible({ timeout: 500 });
    }).toPass();
    await page.keyboard.press('Control+k');
    await expect(panel(page)).toHaveCount(0);

    expect(addresses.some((a) => a.endsWith('/search'))).toBe(true);
    expect(addresses.filter((a) => /saffron|zelda|555|0142/i.test(a))).toEqual([]);
  } finally {
    await asOwner(async (q) => {
      await q.query('delete from orders where id = $1', [ids.order]);
      await q.query('delete from stock_items where id = $1', [ids.stock]);
      await q.query('delete from customers where id = $1', [ids.customer]);
    });
  }
});

test('on a Mac the shortcut is ⌘K', async ({ browser }) => {
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await signIn(page);
  await expect(bar(page).getByRole('button', { name: /^Search/ })).toHaveText(/⌘K$/);
  await expect(async () => {
    await page.keyboard.press('Meta+k');
    await expect(box(page)).toBeFocused({ timeout: 500 });
  }).toPass();
  await context.close();
});

test('the day is the location’s, not the browser’s, and opens the dashboard of another', async ({
  browser,
}) => {
  // Two clocks that are never on New York's date both: one of these browsers is always on another day.
  for (const timezoneId of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const context = await browser.newContext({
      timezoneId,
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    await signIn(page);
    const venue = await onCamden(page);
    const today = tradingDay(new Date(), venue.timezone, venue.dayRolloverHour);
    const long = (day: string) =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
      });
    await expect(bar(page).locator('time')).toHaveAttribute('datetime', today);

    const calendar = page.getByRole('dialog', { name: 'Open the dashboard for a day' });
    await expect(async () => {
      await bar(page)
        .getByRole('button', { name: /trading day at Camden High St/ })
        .click();
      await expect(calendar).toBeVisible({ timeout: 500 });
    }).toPass();
    await expect(calendar.locator('[aria-current="date"]')).toBeFocused();
    if (timezoneId === 'Pacific/Kiritimati') await shot(page, 'calendar');
    // The day before, with the keyboard.
    const before = addDays(today, -1);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`range=custom&from=${before}&to=${before}$`));
    await expect(page.getByRole('main').getByText(long(before)).first()).toBeVisible();
    await expect(calendar).toHaveCount(0);
    // The bar still says which day it is; the calendar marks the one shown, and today leads back.
    await expect(bar(page).locator('time')).toHaveAttribute('datetime', today);
    await bar(page)
      .getByRole('button', { name: /trading day at/ })
      .click();
    await expect(calendar.locator('[aria-selected="true"]')).toHaveCount(1);
    if (today.slice(0, 7) !== before.slice(0, 7))
      await calendar.getByRole('button', { name: 'Next month' }).click();
    await calendar.locator('[aria-current="date"]').click();
    await expect(page).toHaveURL(/\/$/);
    await context.close();
  }
});

test('full screen follows the real state, and is not offered where there is none', async ({
  page,
  browser,
}) => {
  await signIn(page);
  const enter = bar(page).getByRole('button', { name: 'Enter full screen' });
  const exit = bar(page).getByRole('button', { name: 'Exit full screen' });
  await expect(async () => {
    await enter.click();
    await expect(exit).toBeVisible({ timeout: 500 });
  }).toPass();
  expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  // Left some other way, like Esc.
  await page.evaluate(() => document.exitFullscreen());
  await expect(enter).toBeVisible();
  await enter.click();
  await exit.click();
  await expect(enter).toBeVisible();
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();

  const context = await browser.newContext();
  const phone = await context.newPage();
  await phone.addInitScript(() =>
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false }),
  );
  await signIn(phone);
  await expect(phone.getByRole('button', { name: 'Enter full screen' })).toHaveCount(0);
  await context.close();
});

test('the account menu: who it is, their profile, and out', async ({ page }) => {
  await signIn(page);
  const open = async () => {
    await expect(async () => {
      await bar(page)
        .getByRole('button', { name: /^Your account, / })
        .click();
      await expect(page.getByRole('menu')).toBeVisible({ timeout: 500 });
    }).toPass();
  };
  await open();
  await expect(page.getByRole('menu')).toContainText('owner');
  await shot(page, 'account');
  await page.getByRole('menuitem', { name: 'Your profile' }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await open();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/locations');
  await expect(page).toHaveURL(/\/login/); // the session really ended
});

test('nothing overlaps at any width: the search shrinks first, then the sync pill, then the day goes', async ({
  page,
}) => {
  await signIn(page);
  const venue = await onCamden(page);
  const relay = randomUUID();
  try {
    // A silent Relay: the pill has the venue's name in it, its longest words.
    await asOwner((q) =>
      q.query(
        `insert into devices (id, org_id, business_id, location_id, name, kind, token_hash, last_seen_at, public_key)
         values ($4, $1, $2, $3, 'E2E office PC', 'relay', $5, now() - interval '1 hour', 'e2e')`,
        [venue.org, venue.businessId, venue.id, relay, randomUUID()],
      ),
    );
    await page.goto('/reports/supplier-aging'); // a long title
    const search = bar(page).getByText('Search orders, items, guests');
    const pill = bar(page).getByRole('status');
    const day = bar(page).locator('time');
    const wide = async (width: number) => {
      const b = await pill.boundingBox();
      return {
        width,
        search: await search.isVisible(),
        pill: b!.width > 5,
        day: await day.isVisible(),
      };
    };
    const seen = [];
    const wrong = () =>
      page.evaluate(() => {
        const row = document.querySelector('header > div')!;
        const boxes = [...row.children]
          .map((el) => ({
            name: el.textContent || el.getAttribute('aria-label'),
            r: el.getBoundingClientRect(),
          }))
          .filter(({ r }) => r.width > 1);
        const out: string[] = [];
        boxes.forEach((a, i) => {
          const next = boxes[i + 1];
          if (next && a.r.right > next.r.left) out.push(`${a.name} runs into ${next.name}`);
          if (a.r.right > window.innerWidth) out.push(`${a.name} is cut off`);
        });
        const title = row.querySelector('h1')!.getBoundingClientRect().width;
        if (title < 60) out.push(`${Math.round(title)}px left for the title`);
        if (document.documentElement.scrollWidth > window.innerWidth)
          out.push('the page scrolls sideways');
        return out;
      });
    const widths = [1440, 1280, 1024, 768, 390];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      seen.push(await wide(width));
      expect(await wrong(), `${width}px`).toEqual([]);
      await shot(page, `top-bar-${width}`);
    }
    expect(seen).toEqual([
      { width: 1440, search: true, pill: true, day: true },
      { width: 1280, search: false, pill: true, day: true },
      { width: 1024, search: false, pill: false, day: true },
      { width: 768, search: false, pill: false, day: true },
      { width: 390, search: false, pill: false, day: false },
    ]);
    // Nor in the customizer's other fonts, whose letters are wider.
    for (const font of ['dm-sans', 'source-serif']) {
      await page.evaluate(async (f) => {
        document.documentElement.dataset.font = f;
        document.body.getBoundingClientRect(); // asks for the font's files
        await document.fonts.ready;
      }, font);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        expect(await wrong(), `${font}, ${width}px`).toEqual([]);
      }
    }
    // The icons still say it, and the menu panel is where it was.
    await expect(bar(page).getByTitle('Camden High St offline')).toBeVisible();
    await bar(page).getByRole('button', { name: 'Search orders, items, guests' }).click();
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await bar(page).getByRole('button', { name: 'Open the menu' }).click();
    const menu = page.getByRole('dialog', { name: 'Tably HQ' });
    await expect(menu.getByRole('searchbox', { name: 'Find a page' })).toBeVisible();
  } finally {
    await asOwner((q) => q.query('delete from devices where id = $1', [relay]));
  }
});
