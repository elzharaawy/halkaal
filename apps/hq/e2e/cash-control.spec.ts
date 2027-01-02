import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';
import { backdateDrawer, purgeLocations } from './purge';

// Cash control on the till and in HQ, at a venue of the test's own: payments a waiter takes are checked by a manager, the
// cashier screen shows no total until Show, a drawer of the day before stops new orders, and HQ closes it.
// `relay-offline.spec.ts` closes a drawer from HQ through a real Relay.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const usd = (minor: number) =>
  (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Pictures for docs/design/13 phase 10: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
};

// A tablet held sideways.
test.use({ viewport: { width: 1194, height: 834 }, actionTimeout: 15_000 });

test('check payments, the cashier screen, a drawer from yesterday, and closing it in HQ', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const started = new Date();
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  type Headers = Record<string, string>;
  const call = async (
    method: 'get' | 'post' | 'patch',
    url: string,
    data?: object,
    headers: Headers = owner,
  ) => {
    const r = await request[method](`${API}${url}`, { headers, ...(data ? { data } : {}) });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const { locations } = await call('get', '/locations');
  const run = Date.now().toString(36).slice(-4);
  const name = `E2E Cash ${run}`;
  const { id: venue } = await call('post', '/locations', {
    businessId: locations[0].businessId,
    name,
    timezone: 'America/New_York',
  });
  const people = { waiter: `Wes Till ${run}`, manager: `Mia Till ${run}` };
  const hired: string[] = [];

  try {
    const items = await e2eMenu(request, API, owner, venue);
    for (const [displayName, roleKey, pin] of [
      [people.waiter, 'staff', '2468'],
      [people.manager, 'manager', '8642'],
    ] as const)
      hired.push(
        (await call('post', '/staff', { displayName, roleKey, locationId: venue, pin }))
          .membershipId,
      );
    const table = async (n: string, posX: number) =>
      (await call('post', `/locations/${venue}/tables`, {
        name: n,
        area: 'Main',
        seats: 4,
        posX,
        posY: 30,
      })) as { id: string; name: string };
    const [one, two, three] = [await table('1', 20), await table('2', 50), await table('3', 80)];
    const { code } = await call('post', '/devices/pairing-codes', {
      locationId: venue,
      name: 'E2E till',
      kind: 'terminal',
    });
    const { deviceToken } = await call('post', '/devices/pair', { code });
    const wes = {
      authorization: `Bearer ${
        (
          await call(
            'post',
            '/auth/pin-login',
            { membershipId: hired[0], pin: '2468' },
            { 'x-device-token': deviceToken },
          )
        ).accessToken
      }`,
    };

    // ── HQ: this venue wants waiters' payments checked ──────────────────────
    const hq = await page.context().newPage();
    await hq.setViewportSize({ width: 1440, height: 900 });
    await hq.goto('/login');
    await hq.getByLabel('Email').fill(OWNER.email);
    await hq.getByLabel('Password').fill(OWNER.password);
    await hq.getByRole('button', { name: 'Sign in' }).click();
    await expect(hq.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await hq.goto(`/locations/${venue}/bills`);
    const setting = hq.getByRole('group', { name: 'Check payments waiters take' });
    const other = hq.getByRole('group', { name: 'Protect other waiters’ bills' });
    await expect(setting.getByText('Off', { exact: true })).toBeVisible();
    await setting.getByRole('button', { name: 'Turn on' }).click();
    await expect(setting.getByText('On', { exact: true })).toBeVisible();
    await expect(other.getByText('Off', { exact: true })).toBeVisible();
    await shot(hq, 'hq-check-setting');

    // ── A drawer with $100, $20 in, $5 out; Wes takes one bill in cash and one by card; one stays open ──
    const shift = await call('post', `/locations/${venue}/shifts`, { openingFloatMinor: 10_000 });
    await call('post', `/shifts/${shift.id}/cash`, {
      kind: 'in',
      amountMinor: 2_000,
      reason: 'Change from the bank',
    });
    await call('post', `/shifts/${shift.id}/cash`, {
      kind: 'out',
      amountMinor: 500,
      reason: 'Parking',
    });
    const bill = async (tableId: string) => {
      let o = await call(
        'post',
        '/orders',
        { locationId: venue, type: 'dine_in', tableId, covers: 2 },
        wes,
      );
      o = await call('post', `/orders/${o.id}/lines`, { menuItemId: items.lasagne.id }, wes);
      return (await call('post', `/orders/${o.id}/send`, { version: o.version }, wes)).order as {
        id: string;
        orderNumber: number;
        totalMinor: number;
      };
    };
    const cash = await bill(one.id);
    const total = cash.totalMinor;
    await call(
      'post',
      `/orders/${cash.id}/payments`,
      { method: 'cash', amountMinor: total, tenderedMinor: total },
      wes,
    );
    const card = await bill(two.id);
    const paidByCard = await call(
      'post',
      `/orders/${card.id}/payments`,
      { method: 'card', amountMinor: total, tipMinor: 400, reference: 'A1B2C3' },
      wes,
    );
    expect(paidByCard.order.payments[0].check).toEqual({ status: 'to_check', checks: [] });
    const unpaid = await bill(two.id);

    // ── The till: Wes sees no cashier screen and nothing to confirm ─────────
    const staffIn = async (who: string, pin: string) => {
      await page.getByRole('button', { name: new RegExp(who) }).click();
      await page.getByRole('group', { name: 'Enter your PIN' }).focus();
      await page.keyboard.type(pin);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('region', { name: 'Floor plan' })).toBeVisible();
    };
    await page.addInitScript(
      (token) => localStorage.setItem('tably.deviceToken', token),
      deviceToken as string,
    );
    await page.goto(TERMINAL);
    await staffIn(people.waiter, '2468');
    const drawerButton = page.getByRole('button', { name: 'Cash drawer' });
    const cashier = page.getByRole('button', { name: 'Cashier', exact: true });
    const toCheck = page.getByRole('button', { name: /^Check payments \(/ });
    await expect(drawerButton).toBeVisible();
    await expect(cashier).toHaveCount(0);
    await expect(toCheck).toHaveCount(0);
    await page.getByRole('button', { name: /^Lock the terminal/ }).click();

    // ── Mia: nothing is shown, or even sent, until Show ─────────────────────
    const answers: { totals: unknown; payments: { amountMinor: number | null }[] }[] = [];
    page.on('response', (r) => {
      if (/\/cashier(\?|$)/.test(r.url()) && r.ok())
        void r.json().then(
          (b) => answers.push(b),
          () => undefined,
        );
    });
    await staffIn(people.manager, '8642');
    await cashier.click();
    const payments = page.getByRole('region', { name: 'Payments this shift' });
    const open = page.getByRole('region', { name: 'Open shift' });
    const left = page.getByRole('region', { name: 'Bills not paid' });
    const expected = 10_000 + total + 2_000 - 500;
    await expect(payments).toContainText('Cash · 1 payment');
    await expect(payments).toContainText('Hidden');
    await expect(open).toContainText('Opening float$100.00');
    await expect(page.getByRole('main')).not.toContainText(usd(expected));
    await expect(payments).not.toContainText('$');
    await expect(left).toContainText('Table 2');
    await expect.poll(() => answers.length).toBeGreaterThan(0);
    for (const a of answers) {
      expect(a.totals).toBeNull();
      expect(a.payments.every((p) => p.amountMinor === null)).toBe(true);
    }
    await shot(page, 'till-cashier-hidden');
    await page.getByRole('button', { name: 'Show totals' }).click();
    await expect(open).toContainText(`Should be in the drawer${usd(expected)}`);
    await expect(payments).toContainText(`Cash · 1 payment${usd(total)}`);
    await expect(payments).toContainText('Tips$4.00');
    await expect(payments).toContainText(`Total taken${usd(2 * total + 400)}`);
    const moved = page.getByRole('region', { name: 'Cash in and out' });
    await expect(moved).toContainText('Total in$20.00');
    await expect(moved).toContainText('Total out$5.00');
    await expect(left).toContainText(`1 bill${usd(total)}`);
    await shot(page, 'till-cashier-shown');
    await page.getByRole('button', { name: 'Hide totals' }).click();
    await expect(payments).not.toContainText('$');
    await page.getByRole('button', { name: 'Show totals' }).click();
    await expect(payments).toContainText(usd(total));
    // Leaving the screen hides them again.
    await page.getByRole('button', { name: 'Cashier', exact: true }).click();
    await cashier.click();
    await expect(page.getByRole('button', { name: 'Show totals' })).toBeVisible();
    await expect(payments).toContainText('Hidden');
    await page.getByRole('button', { name: 'Cashier', exact: true }).click();

    // ── She checks the two payments: one is right, one is not on the card machine ──
    await expect(toCheck).toHaveText('Check payments (2)');
    await toCheck.click();
    const list = page.getByRole('list', { name: 'Payments to check' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await shot(page, 'till-check-payments');
    const inCash = list.getByRole('listitem', { name: `Table 1, Cash ${usd(total)}` });
    const onCard = list.getByRole('listitem', { name: `Table 2, Card ${usd(total + 400)}` });
    await expect(onCard).toContainText('code A1B2C3');
    await inCash.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'confirmed' })).toBeVisible();
    await expect(inCash).toHaveCount(0);
    await onCard.getByRole('button', { name: 'Problem' }).click();
    const report = page.getByRole('dialog', { name: 'Report a problem' });
    await report.getByRole('radio', { name: 'Not on the card machine' }).click();
    await shot(page, 'till-payment-problem');
    await report.getByRole('button', { name: 'Report problem' }).click();
    await expect(onCard).toContainText('Not on the card machine');
    await expect(onCard.getByRole('button', { name: 'Settled, confirm' })).toBeVisible();
    // The bill and the payment are as they were.
    const after = await call('get', `/orders/${card.id}`);
    expect(after).toMatchObject({ status: 'paid', paidMinor: total, balanceMinor: 0 });
    expect(after.payments[0]).toMatchObject({ amountMinor: total, tipMinor: 400 });
    await page.getByRole('button', { name: 'Check payments', exact: true }).click();

    // ── HQ: the payment with the problem, and who said so ───────────────────
    await hq.goto(`/reports/payments?location=${venue}`);
    const rows = hq
      .getByRole('table', { name: 'Payments and refunds' })
      .getByRole('row')
      .filter({ hasText: name });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: `#${cash.orderNumber}` })).toContainText(
      `Confirmed by ${people.manager}`,
    );
    await shot(hq, 'hq-payments-check');
    await hq.getByRole('combobox', { name: 'Check', exact: true }).selectOption({
      label: 'Problem',
    });
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(
      `Problem reported by ${people.manager}: Not on the card machine`,
    );

    // ── The drawer is yesterday's: no new order, but the open bill goes on ──
    await backdateDrawer(shift.id, started);
    const notice = page.getByRole('alert', { name: 'Drawer from an earlier day' });
    await expect(notice).toContainText('is still open. Count and close it before new orders', {
      timeout: 30_000,
    });
    const takeaway = page.getByRole('button', { name: 'Takeaway', exact: true });
    await expect(takeaway).toBeDisabled();
    await page.getByRole('button', { name: `Table ${three.name}, free` }).click();
    await expect(page.getByRole('button', { name: `Open table ${three.name}` })).toBeDisabled();
    await shot(page, 'till-old-drawer');
    // Not only on the screen: the server refuses it too, and says why.
    const refused = await request.post(`${API}/orders`, {
      headers: wes,
      data: { locationId: venue, type: 'takeaway', covers: 1 },
    });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('OLD_SHIFT_OPEN');
    await page.getByRole('button', { name: new RegExp(`^Table ${two.name}, `) }).click();
    const order = page.getByRole('complementary', { name: 'Order' });
    await page.getByRole('searchbox', { name: 'Find an item' }).fill('e2e tira');
    await page
      .getByRole('region', { name: 'Menu' })
      .getByRole('button', { name: new RegExp(`^${items.tiramisu.name}`) })
      .click();
    await expect(order.getByText(items.tiramisu.name)).toBeVisible();
    await order.getByRole('button', { name: /^Send to kitchen/ }).click();
    await order.getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await expect
      .poll(async () => (await call('get', `/orders/${unpaid.id}`)).status, { timeout: 15_000 })
      .toBe('paid');
    // A manager's own payment needs no check.
    expect((await call('get', `/orders/${unpaid.id}`)).payments[0].check).toBeNull();

    // ── Closed from HQ: $3.00 short, with a reason ──────────────────────────
    await hq.goto(`/shifts?location=${venue}`);
    const now = hq.getByRole('region', { name });
    await expect(now).toContainText('Open since');
    await expect(now).toContainText('the tills take no new orders until it is closed');
    await now.getByRole('button', { name: 'Close drawer…' }).click();
    const close = hq.getByRole('dialog', { name: `Close the drawer at ${name}` });
    await expect(close).toContainText(`Should be in the drawer${usd(expected)}`);
    await close.getByLabel('Cash counted').fill(((expected - 300) / 100).toFixed(2));
    await expect(close).toContainText('$3.00 short');
    await close.getByLabel('Reason').fill('Left open last night');
    await shot(hq, 'hq-close-drawer');
    await close.getByRole('button', { name: 'Close drawer' }).click();
    await expect(close).toBeHidden();
    await expect(now).toContainText('Drawer closed');
    const past = hq.getByRole('table', { name: 'Past shifts' }).getByRole('row').nth(1);
    await expect(past).toContainText('Olivia Harbour, in HQ');
    await expect(past).toContainText('Closed in HQ: Left open last night');
    await expect(past).toContainText(usd(expected - 300));
    await shot(hq, 'hq-shift-closed');
    // The same drawer cannot be closed again, here or on the till.
    const twice = await request.post(`${API}/shifts/${shift.id}/close`, {
      headers: owner,
      data: {},
    });
    expect(twice.status()).toBe(409);

    // ── And the till takes orders again ─────────────────────────────────────
    await page.goto(TERMINAL);
    await staffIn(people.manager, '8642');
    await expect(takeaway).toBeEnabled({ timeout: 30_000 });
    await expect(notice).toHaveCount(0);
    await hq.close();
  } finally {
    for (const id of hired)
      await request.patch(`${API}/staff/${id}`, { headers: owner, data: { isActive: false } });
    await purgeLocations([venue]);
  }
});
