import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import type { HqKitchenBoard } from '@tably/domain';
import path from 'node:path';
import { e2eMenu, type E2eItems } from './menu';
import { darkLook, openPage } from './nav';
import { backdateOrder, backdateRelay, backdateTicket, purgeLocations } from './purge';
import { buildRelayApps, RelayProcess } from './relay-process';

// HQ's three kitchen pages and the kitchen's own screen side by side, each time at a venue of the test's own: without a
// Relay, where both change the tickets in the cloud, and with a real one (its own SQLite file, paired with the real API),
// which serves the kitchen screen itself and which HQ asks.

const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const KDS = `http://localhost:${process.env.E2E_KDS_PORT ?? 5176}/kds/`;
const RELAY_PORT = Number(process.env.E2E_RELAY_PORT ?? 4110);
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const PIN = '2468';
/** Both ask every five seconds. */
const SOON = { timeout: 15_000 };
/** At a Relay: HQ asks, the Relay hears of it, does it and sends it. */
const RELAYED = { timeout: 25_000 };

/** Pictures: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir)
    await page.screenshot({
      path: path.join(dir, `${name}.png`),
      animations: 'disabled',
      fullPage,
    });
};

test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

type Headers = Record<string, string>;
interface Sent {
  id: string;
  orderNumber: number;
  version: number;
  totalMinor: number;
  lines: {
    id: string;
    name: string;
    ticketId: string;
    kitchen: { servedByName: string | null; ask: { id: string; reason: string } | null } | null;
  }[];
}

/** A venue with tables, a waiter, a till and a kitchen screen, and HQ open on it. */
async function venueOf(request: APIRequestContext, page: Page, what: string) {
  const started = new Date();
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner: Headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    url: string,
    data?: object,
    headers: Headers = owner,
  ) => {
    const r = await request[method](url.startsWith('http') ? url : `${API}${url}`, {
      headers,
      ...(data ? { data } : {}),
    });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const { locations } = await call('get', '/locations');
  const run = Date.now().toString(36).slice(-4);
  const name = `E2E ${what} ${run}`;
  const { id } = await call('post', '/locations', {
    businessId: locations[0].businessId,
    name,
    timezone: 'America/New_York',
  });
  const items: E2eItems = await e2eMenu(request, API, owner, id);
  const tables: Record<string, string> = {};
  for (const [i, t] of ['4', 'Bar 2', '7', '9'].entries())
    tables[t] = (
      await call('post', `/locations/${id}/tables`, {
        name: t,
        area: 'Main',
        seats: 4,
        posX: 15 + 20 * i,
        posY: 30,
      })
    ).id;
  const waiter = `Wes Kitchen ${run}`;
  const { membershipId } = await call('post', '/staff', {
    displayName: waiter,
    roleKey: 'staff',
    locationId: id,
    pin: PIN,
  });
  const businessId: string = locations[0].businessId;
  const device = async (kind: 'terminal' | 'kds') => {
    const { code } = await call('post', '/devices/pairing-codes', {
      locationId: id,
      name: `E2E ${kind}`,
      kind,
    });
    return (await call('post', '/devices/pair', { code })).deviceToken as string;
  };
  const till = { 'x-device-token': await device('terminal') };
  const screen = { 'x-device-token': await device('kds') };
  /** The waiter, signed in on the till: in the cloud, or on the venue's Relay. */
  const wes = async (base = API): Promise<Headers> => {
    const body = { membershipId, pin: PIN };
    const { accessToken } = await call('post', `${base}/auth/pin-login`, body, till);
    return { ...till, authorization: `Bearer ${accessToken}` };
  };
  /** A bill sent to the kitchen. */
  const bill = async (
    table: string | null,
    lines: { menuItemId: string; quantity?: number; note?: string }[],
    base = API,
  ): Promise<Sent> => {
    const by = await wes(base);
    let o = await call(
      'post',
      `${base}/orders`,
      table
        ? { locationId: id, type: 'dine_in', tableId: tables[table], covers: 2 }
        : { locationId: id, type: 'takeaway' },
      by,
    );
    for (const line of lines) o = await call('post', `${base}/orders/${o.id}/lines`, line, by);
    return (await call('post', `${base}/orders/${o.id}/send`, { version: o.version }, by)).order;
  };
  const ticketOf = (o: Sent, item: { name: string }) =>
    o.lines.find((l) => l.name === item.name)!.ticketId;

  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Location' }).click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
    page.getByRole('option', { name, exact: true }).click(),
  ]);
  await expect(page.getByRole('combobox', { name: 'Location' })).toContainText(name);
  /** What no tap of the kitchen may ever change. */
  const money = async (bills: Sent[]) => ({
    bills: await Promise.all(
      bills.map(async (b) => {
        const o = await call('get', `/orders/${b.id}`);
        const { version, status, subtotalMinor, taxMinor, totalMinor, paidMinor, payments } = o;
        return { version, status, subtotalMinor, taxMinor, totalMinor, paidMinor, payments };
      }),
    ),
    journal: (
      await call(
        'get',
        `/businesses/${businessId}/journal?from=2026-01-01&to=2099-12-31&locationId=${id}`,
      )
    ).entries,
    stock: await call('get', `/locations/${id}/stock-levels`),
  });
  return {
    id,
    name,
    started,
    owner,
    items,
    waiter,
    screen,
    till,
    wes,
    call,
    bill,
    ticketOf,
    money,
  };
}

const LANES = ['Start cooking', 'Cooking', 'Finish'] as const;
type LaneName = (typeof LANES)[number];

/**
 * What a board shows, as both apps must show it: per lane its tickets in order, with every word, every button and the
 * colour of the heading. Without the timers' seconds, which pass while the two are read.
 */
const boardOf = (page: Page) =>
  page.evaluate((lanes) => {
    const words = (e: Element) => (e.textContent ?? '').replace(/\d+:\d\d/g, 'm:ss');
    return lanes.map((name) => {
      const lane = document.querySelector(`section[aria-label="${name}"]`);
      return [...(lane?.querySelectorAll('article') ?? [])].map((card) => ({
        name: card.getAttribute('aria-label'),
        words: words(card),
        tone: card.querySelector('header')!.className,
        buttons: [...card.querySelectorAll('button')].map(
          (b) => `${b.getAttribute('aria-label') ?? words(b)}${b.disabled ? ' (waits)' : ''}`,
        ),
      }));
    });
  }, LANES);

/** HQ and the kitchen screen, open on the same venue. */
function sideBySide(hq: Page, kitchen: Page, soon: { timeout: number }) {
  const cardOn = (page: Page, title: string) =>
    page.getByRole('article', { name: `Ticket ${title}`, exact: true });
  return {
    cardOn,
    /** Both show the tickets in these lanes, and the same words, colours and buttons on each. */
    same: async (wanted: Partial<Record<LaneName, string[]>>) => {
      const lanes = LANES.map((l) => (wanted[l] ?? []).map((t) => `Ticket ${t}`));
      const inLanes = (board: { name: string | null }[][]) =>
        board.map((l) => l.map((t) => t.name));
      for (const page of [hq, kitchen])
        await expect.poll(async () => inLanes(await boardOf(page)), soon).toEqual(lanes);
      await expect
        .poll(async () => {
          const [a, b] = await Promise.all([boardOf(hq), boardOf(kitchen)]);
          return JSON.stringify(a) === JSON.stringify(b) ? 'the same' : { hq: a, kitchen: b };
        }, soon)
        .toBe('the same');
      // The stations with their numbers too, and the line at the foot where it does not say what the last tap came to.
      const around = async (page: Page) => {
        const foot = await page.locator('footer').getByRole('status').innerText();
        return [
          await page.getByRole('navigation', { name: 'Stations' }).innerText(),
          foot.startsWith('Recalled ') ? null : foot,
        ];
      };
      await expect
        .poll(async () => {
          const [[chipsA, footA], [chipsB, footB]] = await Promise.all([
            around(hq),
            around(kitchen),
          ]);
          return [chipsA === chipsB, !footA || !footB || footA === footB];
        }, soon)
        .toEqual([true, true]);
    },
    tap: (page: Page, title: string, button: string) =>
      cardOn(page, title)
        .getByRole('button', { name: `${button}: ${title}`, exact: true })
        .click(),
  };
}

/** The kitchen screen of the venue, paired: in a browser of its own, as on its tablet. */
async function kitchenScreen(browser: Browser, url: string, token: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((t) => localStorage.setItem('tably.kdsDeviceToken', t), token);
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

/** "Can't make this" in the dialog of either screen: another reason than sold out. */
async function sayWhy(page: Page) {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Another reason' }).click();
  await dialog.getByLabel('Say why').fill('The oven is broken');
  await dialog.getByRole('button', { name: 'Tell the waiter' }).click();
  await expect(dialog).toHaveCount(0);
}

/** What may be tapped on a card or a page: nothing that only looks as if it could. */
const buttonsIn = (at: Locator) =>
  at
    .getByRole('button')
    .evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent));

const noneSticksOut = (page: Page) =>
  expect
    .poll(() => page.locator('main').evaluate((m) => m.scrollWidth - m.clientWidth))
    .toBeLessThanOrEqual(0);

test('without a Relay: HQ and the kitchen screen show the same tickets after every tap, whoever taps', async ({
  page: hq,
  request,
  browser,
}) => {
  test.setTimeout(300_000);
  const v = await venueOf(request, hq, 'Kitchen');
  const { items, call } = v;
  const errors: string[] = [];
  hq.on('pageerror', (e) => errors.push(e.message));
  const kitchen = await kitchenScreen(browser, KDS, v.screen['x-device-token']!);
  const { same, tap, cardOn } = sideBySide(hq, kitchen, SOON);
  try {
    const a = await v.bill('4', [
      { menuItemId: items.lasagne.id, quantity: 2, note: 'Nut allergy' },
      { menuItemId: items.bruschetta.id },
    ]);
    const b = await v.bill(null, [{ menuItemId: items.tiramisu.id }]);
    // Paid before it is cooked: the kitchen still has to make it.
    const paid = await v.bill('Bar 2', [{ menuItemId: items.espresso.id, quantity: 2 }]);
    await call(
      'post',
      `/orders/${paid.id}/payments`,
      { method: 'card', amountMinor: paid.totalMinor, reference: 'E2E1' },
      await v.wes(),
    );
    const bills = [a, b, paid];
    const before = await v.money(bills);
    expect(before.journal).toHaveLength(1);
    const away = `Takeaway #${b.orderNumber}`;

    await openPage(hq, 'Kitchen', 'Kitchen display');
    await kitchen.getByRole('button', { name: /^All stations: \d+ new/ }).click();
    await same({ 'Start cooking': ['4', away, 'Bar 2'] });
    await expect(cardOn(hq, '4')).toContainText('! Nut allergy');
    await shot(hq, 'kitchen-hq-new');
    await shot(kitchen, 'kitchen-screen-new');

    // ── Start, finish, bump and recall, in turn from either side ────────────
    await tap(hq, '4', 'Start cooking');
    await same({ 'Start cooking': [away, 'Bar 2'], Cooking: ['4'] });
    await tap(kitchen, '4', 'Finish cooking');
    await same({ 'Start cooking': [away, 'Bar 2'], Finish: ['4'] });
    await tap(hq, '4', 'Bump ticket');
    await same({ 'Start cooking': [away, 'Bar 2'] });
    await kitchen.getByRole('button', { name: 'Recall last bumped' }).click();
    await same({ 'Start cooking': [away, 'Bar 2'], Finish: ['4'] });
    await tap(kitchen, '4', 'Bump ticket');
    await same({ 'Start cooking': [away, 'Bar 2'] });
    await hq.getByRole('button', { name: 'Recall last bumped' }).click();
    await expect(hq.getByRole('status').filter({ hasText: 'Recalled 4' })).toBeVisible();
    await same({ 'Start cooking': [away, 'Bar 2'], Finish: ['4'] });

    // ── One item, and its undo ──────────────────────────────────────────────
    await cardOn(hq, '4')
      .getByRole('button', { name: `Undo ready: ${items.bruschetta.name}` })
      .click();
    await same({ 'Start cooking': [away, 'Bar 2'], Cooking: ['4'] });
    await cardOn(kitchen, '4')
      .getByRole('button', { name: new RegExp(`^1× ${items.bruschetta.name}: .*Tap when ready`) })
      .click();
    await same({ 'Start cooking': [away, 'Bar 2'], Finish: ['4'] });

    // ── Both tap the same ticket at the same moment: it counts once ─────────
    await Promise.all([tap(hq, away, 'Start cooking'), tap(kitchen, away, 'Start cooking')]);
    await same({ 'Start cooking': ['Bar 2'], Cooking: [away], Finish: ['4'] });
    // And twice on one screen, faster than anybody can look.
    await cardOn(hq, away)
      .getByRole('button', { name: `Finish cooking: ${away}` })
      .dblclick();
    await same({ 'Start cooking': ['Bar 2'], Finish: ['4', away] });
    await cardOn(kitchen, away)
      .getByRole('button', { name: `Undo ready: ${items.tiramisu.name}` })
      .click();
    await same({ 'Start cooking': ['Bar 2'], Cooking: [away], Finish: ['4'] });

    // ── "Can't make this": asked in HQ, taken back in the kitchen, and the other way round ─
    await cardOn(hq, away)
      .getByRole('button', { name: `Can’t make this: ${items.tiramisu.name}` })
      .click();
    await shot(hq, 'kitchen-hq-cant-make');
    await sayWhy(hq);
    await expect(cardOn(kitchen, away)).toContainText('Can’t make: The oven is broken', SOON);
    await same({ 'Start cooking': ['Bar 2'], Cooking: [away], Finish: ['4'] });
    await expect(
      cardOn(hq, away).getByRole('button', { name: 'Waiting for the waiter' }),
    ).toBeDisabled();
    await shot(hq, 'kitchen-hq');
    await shot(kitchen, 'kitchen-screen');
    await cardOn(kitchen, away)
      .getByRole('button', { name: `We can make it: ${items.tiramisu.name}` })
      .click();
    await expect(cardOn(hq, away)).not.toContainText('Can’t make:', SOON);
    await same({ 'Start cooking': ['Bar 2'], Cooking: [away], Finish: ['4'] });
    await tap(hq, 'Bar 2', 'Start cooking');
    await tap(hq, 'Bar 2', 'Finish cooking');
    await same({ Cooking: [away], Finish: ['4', 'Bar 2'] });

    // Nothing of it touched a bill, a payment, the books or the stock.
    expect(await v.money(bills)).toEqual(before);

    // ── The waiter: a void, and served ──────────────────────────────────────
    const c = await v.bill('7', [
      { menuItemId: items.bruschetta.id },
      { menuItemId: items.tiramisu.id },
    ]);
    const line = (o: Sent, item: { name: string }) => o.lines.find((l) => l.name === item.name)!;
    await same({ 'Start cooking': ['7'], Cooking: [away], Finish: ['4', 'Bar 2'] });
    await cardOn(kitchen, '7')
      .getByRole('button', { name: `Can’t make this: ${items.bruschetta.name}` })
      .click();
    await sayWhy(kitchen);
    await expect(cardOn(hq, '7')).toContainText('Can’t make: The oven is broken', SOON);
    const asked = (await call('get', `/orders/${c.id}`)) as Sent;
    const { ask } = line(asked, items.bruschetta).kitchen!;
    await call(
      'post',
      `/orders/${c.id}/lines/${line(asked, items.bruschetta).id}/void`,
      { version: asked.version, askId: ask!.id },
      await v.wes(),
    );
    await expect(cardOn(hq, '7')).toContainText('(void)', SOON);
    await same({ 'Start cooking': ['7'], Cooking: [away], Finish: ['4', 'Bar 2'] });
    await call('post', `/orders/${a.id}/served`, { served: true }, await v.wes());
    await same({ 'Start cooking': ['7'], Cooking: [away], Finish: ['Bar 2'] });

    // ── 86 an item, and the order beside the page ───────────────────────────
    await hq.getByRole('button', { name: '86 an item' }).click();
    const tile = (on: Page) =>
      on.getByRole('dialog').getByRole('button', { name: new RegExp(`^${items.espresso.name}`) });
    await tile(hq).click();
    await expect(tile(hq)).toHaveAttribute('aria-pressed', 'true');
    await hq.keyboard.press('Escape');
    await kitchen.getByRole('button', { name: '86 an item' }).click();
    await expect(tile(kitchen)).toHaveAttribute('aria-pressed', 'true');
    await tile(kitchen).click();
    await expect(tile(kitchen)).toHaveAttribute('aria-pressed', 'false');
    await kitchen.keyboard.press('Escape');
    await cardOn(hq, '7').getByRole('link', { name: '7', exact: true }).click();
    await expect(hq.getByRole('dialog')).toContainText(`#${c.orderNumber}`);
    await hq.keyboard.press('Escape');
    await expect(hq.getByRole('dialog')).toHaveCount(0);

    // ── A ticket of the day before: apart, and the same way on both ─────────
    const old = await v.bill('9', [{ menuItemId: items.lasagne.id }]);
    await backdateOrder(old.id, v.started);
    await same({ 'Start cooking': ['7', '9'], Cooking: [away], Finish: ['Bar 2'] });
    for (const page of [hq, kitchen]) {
      const first = page.getByRole('region', { name: 'Start cooking', exact: true });
      await expect(first.getByRole('heading', { name: 'From earlier days · 1' })).toBeVisible();
      await expect(first).toContainText('1 ticket');
      await expect(cardOn(page, '9')).toContainText('Earlier day');
      await expect(
        page.getByText('Showing 3 kitchen tickets · 1 from an earlier day'),
      ).toBeVisible();
    }

    // ── One station at a time; the address keeps it ─────────────────────────
    const chips = hq.getByRole('navigation', { name: 'Stations' });
    await chips.getByRole('button', { name: /^Bar\s*1$/ }).click();
    await expect(hq).toHaveURL(/station=/);
    await expect(hq.getByRole('article')).toHaveCount(1);
    await hq.reload();
    await expect(hq.getByRole('article')).toHaveCount(1);
    await chips.getByRole('button', { name: /^All/ }).click();
    await expect(hq.getByRole('article')).toHaveCount(4);

    // ── Full screen: the board alone, and its dialogs work in it ────────────
    await hq.getByRole('button', { name: 'Full screen', exact: true }).click();
    const leave = hq.getByRole('button', { name: 'Exit full screen' }).last();
    await expect(leave).toBeVisible();
    await same({ 'Start cooking': ['7', '9'], Cooking: [away], Finish: ['Bar 2'] });
    await expect(cardOn(hq, '7').getByRole('link')).toHaveCount(0);
    await shot(hq, 'kitchen-hq-full-screen');
    await hq.getByRole('button', { name: '86 an item' }).click();
    await expect(tile(hq)).toBeVisible();
    await tile(hq).click({ trial: true });
    await hq.keyboard.press('Escape');
    if (await hq.evaluate(() => document.fullscreenElement !== null)) await leave.click();
    await expect(hq.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();

    // ── With the keyboard alone ─────────────────────────────────────────────
    await cardOn(hq, '7').getByRole('link').focus();
    await hq.keyboard.press('Tab');
    await expect(
      cardOn(hq, '7').getByRole('button', { name: new RegExp(`${items.tiramisu.name}: Sent`) }),
    ).toBeFocused();
    await hq.keyboard.press('Enter');
    await same({ 'Start cooking': ['9'], Cooking: [away, '7'], Finish: ['Bar 2'] });

    // ── HQ's server is out of reach: it keeps the picture, and taps wait ────
    await hq.route('**/kitchen/board?*', (r) => r.abort());
    await expect(hq.getByRole('alert')).toContainText('cannot reach Tably', { timeout: 25_000 });
    await expect(hq.getByRole('article')).toHaveCount(4);
    await expect(
      cardOn(hq, away).getByRole('button', { name: `Finish cooking: ${away}` }),
    ).toBeDisabled();
    await hq.unroute('**/kitchen/board?*');
    await expect(hq.getByRole('alert')).toHaveCount(0, SOON);
    expect(errors).toEqual([]);
  } finally {
    await kitchen.context().close();
    await purgeLocations([v.id]);
  }
});

test('Kitchen orders and Kitchen stations: the same tickets and numbers, and what only HQ has', async ({
  page: hq,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const v = await venueOf(request, hq, 'Stations');
  const { items, call } = v;
  const wes = `Wes ${v.waiter.split(' ').at(-1)![0]!.toUpperCase()}.`;
  const kitchen = await kitchenScreen(browser, KDS, v.screen['x-device-token']!);
  const cardOn = (page: Page, title: string) =>
    page.getByRole('article', { name: `Ticket ${title}`, exact: true });
  const lane = (name: LaneName) => hq.getByRole('region', { name, exact: true });
  try {
    const a = await v.bill('4', [{ menuItemId: items.lasagne.id }]);
    const c = await v.bill('Bar 2', [
      { menuItemId: items.espresso.id, quantity: 2 },
      { menuItemId: items.lasagne.id },
    ]);

    // ── Kitchen orders: the three steps and their names, smaller ────────────
    await openPage(hq, 'Kitchen', 'Kitchen orders');
    await expect(hq).toHaveURL(/\/kitchen\/orders$/);
    await expect(lane('Start cooking').getByRole('article')).toHaveCount(3);
    await expect(cardOn(hq, '4')).toContainText(`#${a.orderNumber} · Kitchen`);
    await expect(cardOn(hq, 'Bar 2')).toHaveCount(2);
    for (const old of ['New orders', 'Preparing', 'Ready to serve', 'Mark ready'])
      await expect(hq.getByRole('main').getByText(old, { exact: true })).toHaveCount(0);
    expect(await buttonsIn(cardOn(hq, '4'))).toEqual(['Start cooking: 4']);
    await shot(hq, 'kitchen-orders');
    await cardOn(hq, '4').getByRole('button').click();
    await expect(lane('Cooking').getByRole('article')).toHaveCount(1);
    await cardOn(hq, '4').getByRole('button', { name: 'Finish cooking: 4' }).click();
    await expect(lane('Finish').getByRole('article')).toHaveCount(1);
    await hq
      .getByRole('navigation', { name: 'Stations' })
      .getByRole('button', { name: /^Bar\s*1$/ })
      .click();
    await expect(hq.getByRole('article')).toHaveCount(1);
    await expect(cardOn(hq, 'Bar 2')).toContainText(items.espresso.name);

    // ── Kitchen stations: the cards of the kitchen screen's start page ──────
    await call(
      'post',
      `/kds/tickets/${v.ticketOf(c, items.lasagne)}/lines/${c.lines.find((l) => l.name === items.lasagne.name)!.id}/cant-make`,
      { id: crypto.randomUUID(), reason: 'No pasta left', soldOut: true },
      v.screen,
    );
    await backdateTicket(v.ticketOf(c, items.espresso), 16, v.started);
    await openPage(hq, 'Kitchen', 'Kitchen stations');
    await expect(hq).toHaveURL(/\/kitchen$/);
    const main = hq.getByRole('main');
    const hqCards = main
      .getByRole('region', { name: 'Stations' })
      .getByRole('link', { name: /: \d+ new, / });
    const startCards = kitchen.getByRole('button', { name: /: \d+ new, / });
    const names = (cards: Locator) =>
      cards.evaluateAll((all) => all.map((e) => [e.getAttribute('aria-label'), e.textContent]));
    await expect(kitchen.getByRole('heading', { name: 'Choose a station' })).toBeVisible();
    await expect(hqCards.filter({ hasText: /^Bar/ })).toHaveAttribute(
      'aria-label',
      'Bar: 1 new, 0 preparing, 0 ready, 1 urgent',
      SOON,
    );
    await expect
      .poll(async () => {
        const [here, there] = await Promise.all([names(hqCards), names(startCards)]);
        return here.length === 4 && JSON.stringify(here) === JSON.stringify(there);
      }, SOON)
      .toBe(true);
    expect((await names(startCards)).at(-1)![0]).toBe(
      'All stations: 2 new, 0 preparing, 1 ready, 1 urgent',
    );
    await expect(main.getByText('Active tickets').locator('..')).toContainText(
      '2 new · 0 preparing',
    );

    const part = (name: string) => hq.getByRole('region', { name, exact: true });
    const attention = part('Needs attention');
    await expect(attention).toContainText(`#${c.orderNumber} · Bar 2 is 16 min old`);
    await expect(attention).toContainText(
      `Can’t make 1× E2E Lasagne for #${c.orderNumber} · Bar 2`,
    );
    await expect(attention).toContainText(`No pasta left · waiting for ${wes} to answer`);
    await attention.getByRole('link', { name: 'Open order' }).first().click();
    await expect(hq.getByRole('dialog')).toContainText(`#${c.orderNumber}`);
    await hq.keyboard.press('Escape');

    // Food that waits to be brought can be marked served, with the name of whoever said so.
    await hq.route('**/kitchen/board?*', async (route) => {
      const answer = (await (await route.fetch()).json()) as HqKitchenBoard;
      for (const t of answer.readyTickets)
        t.doneAt = new Date(Date.parse(answer.now) - 6 * 60_000).toISOString();
      await route.fulfill({ json: answer });
    });
    await expect(attention).toContainText(
      `#${a.orderNumber} · Table 4 has been ready for 6 min`,
      SOON,
    );
    await shot(hq, 'kitchen-stations');
    await shot(kitchen, 'kitchen-screen-start');
    await attention.getByRole('button', { name: 'Mark served' }).click();
    await expect(attention).not.toContainText('has been ready', SOON);
    const served = (await call('get', `/orders/${a.id}`)) as Sent;
    expect(served.version).toBe(a.version);
    const { user } = await call('get', '/me');
    expect(served.lines[0]!.kitchen!.servedByName).toBe(user.displayName);

    const soldOut = part('Sold out');
    await expect(soldOut).toContainText('E2E Lasagne');
    await soldOut.getByRole('button', { name: 'E2E Lasagne back on' }).click();
    await expect(soldOut).not.toContainText('E2E Lasagne', SOON);
    const { items: offered } = await call('get', `/locations/${v.id}/item-availability`);
    expect(offered.find((i: { id: string }) => i.id === items.lasagne.id).isAvailable).toBe(true);
    await hqCards.filter({ hasText: /^Bar/ }).click();
    await expect(hq).toHaveURL(/\/kitchen\/display\?station=/);
    await expect(hq.getByRole('article')).toHaveCount(1);
    await hq.unroute('**/kitchen/board?*');

    // ── Any screen, light and dark, also with long names and notes ──────────
    const more = ['Pizza oven', 'Cold', 'Wood fire and charcoal grill'];
    await hq.route('**/kitchen/board?*', async (route) => {
      const answer = (await (await route.fetch()).json()) as HqKitchenBoard;
      const added = more.map((n, i) => ({ id: `${i}`.padStart(36, '0'), name: n }));
      answer.stations.push(...added);
      for (const s of added)
        answer.numbers.unshift({
          stationId: s.id,
          new: 0,
          preparing: 0,
          ready: 0,
          urgent: 0,
          older: 0,
        });
      for (const t of [...answer.tickets, ...answer.readyTickets])
        for (const l of t.lines) l.note = 'Nocoriander'.repeat(12);
      await route.fulfill({ json: answer });
    });
    for (const [at, name] of [
      ['/kitchen/orders', 'orders'],
      ['/kitchen/display', 'display'],
      ['/kitchen', 'stations'],
    ] as const) {
      await hq.goto(at);
      // It is there from the page's next reading on, five seconds later.
      await expect(hq.getByText(more[2]!).first()).toBeAttached(SOON);
      for (const width of [1440, 1024, 768, 390]) {
        await hq.setViewportSize({ width, height: 900 });
        await noneSticksOut(hq);
        if (name !== 'stations') {
          // Either three lanes, or one with its tabs: a ticket can always be reached.
          const tabs = hq.getByRole('group', { name: 'Lanes' });
          const narrow = await tabs.isVisible();
          // Beside HQ's sidebar, which goes away below 1024px.
          expect(narrow).toBe(width < (name === 'orders' ? 768 : 1440));
          if (narrow) await tabs.getByRole('button', { name: /^Start cooking/ }).click();
          await expect(hq.getByRole('article').first()).toBeVisible();
          await expect(hq.getByRole('button', { name: 'Recall last bumped' })).toBeInViewport();
        }
        await shot(hq, `kitchen-${name}-${width}`);
      }
      await hq.setViewportSize({ width: 1440, height: 900 });
    }
    // HQ's own dark look, which is the person's choice and not the browser's.
    await hq.context().addCookies([darkLook(hq)]);
    for (const at of ['/kitchen/orders', '/kitchen/display', '/kitchen']) {
      await hq.goto(at);
      await expect(hq.locator('html')).toHaveClass(/\bdark\b/);
      await expect(hq.getByText(more[2]!).first()).toBeAttached(SOON);
      await noneSticksOut(hq);
      await shot(hq, `kitchen-${at === '/kitchen' ? 'stations' : at.slice(9)}-dark`);
    }
  } finally {
    await kitchen.context().close();
    await purgeLocations([v.id]);
  }
});

test('with a Relay: HQ asks it, the kitchen screen it serves shows the same, and HQ says when it cannot', async ({
  page: hq,
  request,
  browser,
}) => {
  test.setTimeout(300_000);
  buildRelayApps(['kds']);
  const v = await venueOf(request, hq, 'Relay kitchen');
  const { items } = v;
  const relay = new RelayProcess(RELAY_PORT);
  let kitchen: Page | null = null;
  try {
    await relay.start();
    await relay.pair(request, v.owner, v.id);
    const base = `${relay.url}/api/v1`;
    await v.bill(
      '4',
      [{ menuItemId: items.lasagne.id, quantity: 2 }, { menuItemId: items.bruschetta.id }],
      base,
    );
    await v.bill('7', [{ menuItemId: items.tiramisu.id }], base);

    await hq.goto('/kitchen/display');
    kitchen = await kitchenScreen(browser, `${relay.url}/kds/`, v.screen['x-device-token']!);
    await kitchen.getByRole('button', { name: /^All stations: \d+ new/ }).click();
    const { same, tap, cardOn } = sideBySide(hq, kitchen, RELAYED);
    await same({ 'Start cooking': ['4', '7'] });

    // On its way: the button says so, nothing else of the ticket can be tapped, and the other ticket can.
    await tap(hq, '4', 'Start cooking');
    const sending = cardOn(hq, '4').getByRole('button', { name: 'Sending to the kitchen: 4' });
    await expect(sending).toBeVisible();
    await expect(sending).toBeDisabled();
    await expect(
      cardOn(hq, '4').getByRole('button', { name: `Can’t make this: ${items.lasagne.name}` }),
    ).toBeDisabled();
    await shot(hq, 'kitchen-hq-sending');
    await tap(hq, '7', 'Start cooking');
    await same({ Cooking: ['4', '7'] });
    await tap(kitchen, '4', 'Finish cooking');
    await same({ Cooking: ['7'], Finish: ['4'] });
    await tap(hq, '4', 'Bump ticket');
    await same({ Cooking: ['7'] });
    await hq.getByRole('button', { name: 'Recall last bumped' }).click();
    await same({ Cooking: ['7'], Finish: ['4'] });
    await cardOn(hq, '4')
      .getByRole('button', { name: `Undo ready: ${items.bruschetta.name}` })
      .click();
    await same({ Cooking: ['4', '7'] });
    await cardOn(hq, '7')
      .getByRole('button', { name: `Can’t make this: ${items.tiramisu.name}` })
      .click();
    await sayWhy(hq);
    await expect(cardOn(kitchen, '7')).toContainText('Can’t make: The oven is broken', RELAYED);
    await same({ Cooking: ['4', '7'] });
    await shot(hq, 'kitchen-hq-relay');
    await shot(kitchen, 'kitchen-screen-relay');

    // ── The Relay is gone: the last picture, its age, and no button that cannot work ─
    await relay.sent();
    await relay.stop();
    await backdateRelay(v.id, 3, v.started);
    const notice = hq.getByText(/The Relay at .* cannot be reached/);
    await expect(notice).toContainText('as it was 3 min ago', { timeout: 20_000 });
    await expect(hq.getByRole('article')).toHaveCount(2);
    expect(await buttonsIn(hq.getByRole('article'))).toEqual([]);
    for (const name of ['Recall last bumped', '86 an item'])
      await expect(hq.getByRole('button', { name })).toHaveCount(0);
    await shot(hq, 'kitchen-hq-relay-offline');
    for (const at of ['/kitchen/orders', '/kitchen']) {
      await hq.goto(at);
      await expect(notice).toBeVisible();
      expect(await buttonsIn(hq.getByRole('article'))).toEqual([]);
      await expect(hq.getByRole('button', { name: /Mark served|back on$/ })).toHaveCount(0);
    }

    // ── It is back: so are the buttons ──────────────────────────────────────
    await relay.start();
    await hq.goto('/kitchen/display');
    await expect(cardOn(hq, '4').getByRole('button', { name: 'Finish cooking: 4' })).toBeEnabled({
      timeout: 60_000,
    });
    await expect(notice).toHaveCount(0);
  } finally {
    await kitchen?.context().close();
    await relay.remove();
    await purgeLocations([v.id]);
  }
});
