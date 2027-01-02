import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { closeOpenDrawer } from './drawer';
import { E2E_CATEGORY, e2eMenu } from './menu';
import { buildRelayApps, RelayProcess } from './relay-process';

/**
 * A venue PC that was replaced and is paired again (docs/relay-plan.md §8.9), with two real Relays: both took a card
 * payment for the same bill. The old PC shows the bill as Tably has it and takes no second payment; a bill paid in order is
 * simply paid; and a manager ends the rest in HQ.
 */

const API = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 4000}/api/v1`;
const PORT = Number(process.env.E2E_RELAY_PORT ?? 4110);
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const shot = (page: Page, name: string) =>
  process.env.SIDEBAR_SHOTS
    ? page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, `${name}.png`) })
    : Promise.resolve(null);

interface Bill {
  id: string;
  orderNumber: number;
  version: number;
  status: string;
  balanceMinor: number;
}

test('a PC that is paired again takes no second payment; a manager settles what it did in HQ', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(60_000);
  const [first, second] = [new RelayProcess(PORT), new RelayProcess(PORT + 1)];
  const devices: string[] = [];
  let owner: Record<string, string> = {};
  const tableIds: string[] = [];
  const room = `Again ${Date.now().toString(36)}`;

  /** Somebody signed in on a tablet of this Relay. */
  const headersFor = async (relay: RelayProcess, name: string, pin: string) => {
    const url = `${relay.url}/api/v1`;
    const device = { 'x-device-token': TERMINAL_TOKEN };
    const { staff } = await (
      await request.get(`${url}/terminal/staff`, { headers: device })
    ).json();
    const { membershipId } = staff.find((s: { displayName: string }) => s.displayName === name);
    const login = await request.post(`${url}/auth/pin-login`, {
      headers: device,
      data: { membershipId, pin },
    });
    return { ...device, authorization: `Bearer ${(await login.json()).accessToken}` };
  };
  const signIn = async (relay: RelayProcess, name: string, pin: string) => {
    const headers = await headersFor(relay, name, pin);
    return async <T>(method: 'GET' | 'POST', address: string, data?: object): Promise<T> => {
      const res = await request.fetch(`${relay.url}/api/v1${address}`, { method, headers, data });
      expect(res.ok(), await res.text()).toBe(true);
      return (await res.json()) as T;
    };
  };
  type Till = Awaited<ReturnType<typeof signIn>>;
  const read = (till: Till, bill: Bill) => till<Bill>('GET', `/orders/${bill.id}`);
  const payByCard = async (till: Till, bill: Bill) => {
    const now = await read(till, bill);
    await till('POST', `/orders/${bill.id}/payments`, {
      method: 'card',
      version: now.version,
      amountMinor: now.balanceMinor,
      tipMinor: 0,
      reference: 'A1B2',
    });
  };

  try {
    const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
    owner = { authorization: `Bearer ${login.accessToken}` };
    const { locationId } = await (
      await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
    ).json();
    await closeOpenDrawer(request, API, owner, locationId);
    const items = await e2eMenu(request, API, owner, locationId);
    for (const [name, posX] of [
      ['One', 25],
      ['Two', 75],
    ] as const) {
      const table = await request.post(`${API}/locations/${locationId}/tables`, {
        headers: owner,
        data: { name: `${room} ${name}`, area: room, seats: 2, posX, posY: 40 },
      });
      expect(table.ok(), await table.text()).toBe(true);
      tableIds.push((await table.json()).id);
    }
    buildRelayApps();

    // Two bills on the first PC. Its internet goes, and it is replaced without hearing of it.
    await first.start();
    devices.push(await first.pair(request, owner, locationId));
    const marco = await signIn(first, 'Marco Rossi', '1234');
    const open = async (tableId: string) => {
      const o = await marco<Bill>('POST', '/orders', {
        locationId,
        type: 'dine_in',
        tableId,
        covers: 2,
      });
      await marco('POST', `/orders/${o.id}/lines`, {
        version: o.version,
        menuItemId: items.lasagne.id,
        quantity: 1,
        modifierOptionIds: [],
        seat: null,
        course: 1,
      });
      await marco('POST', `/orders/${o.id}/send`, { version: (await read(marco, o)).version });
      return read(marco, o);
    };
    const twice = await open(tableIds[0]!);
    const once = await open(tableIds[1]!);
    await first.sent();
    await first.stop();
    await first.start({ cut: true });

    // The new PC takes the bills over, and the guests of both pay there.
    await second.start();
    devices.push(await second.pair(request, owner, locationId));
    // One of them had paid on the old PC a moment before.
    await payByCard(await signIn(first, 'Marco Rossi', '1234'), twice);
    const next = await signIn(second, 'Marco Rossi', '1234');
    await payByCard(next, twice);
    await payByCard(next, once);
    await second.sent();

    // The old PC is paired again: it sends what it still had, and compares what it kept.
    await first.stop();
    await first.start();
    await expect
      .poll(async () => (await first.status()).pairing.status, { timeout: 60_000 })
      .toBe('unpaired');
    devices.push(await first.pair(request, owner, locationId));

    await page.addInitScript(
      (token) => localStorage.setItem('tably.deviceToken', token),
      TERMINAL_TOKEN,
    );
    await page.goto(`${first.url}/terminal/`);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    const notice = page.getByRole('alert').filter({ hasText: 'needs a manager' });
    await expect(notice).toContainText(
      '1 bill needs a manager: Tably and this PC do not agree about it.',
    );
    // Both tables are free: new orders work.
    await page.getByRole('tab', { name: room }).click();
    for (const name of ['One', 'Two'])
      await expect(page.getByRole('button', { name: `Table ${room} ${name}, free` })).toBeVisible();
    await shot(page, 'again-floor');

    await notice.getByRole('button', { name: 'See bills' }).click();
    const list = page.getByRole('list', { name: 'Bills on hold' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText(`#${twice.orderNumber}`);
    await expect(list).toContainText('Needs a manager');
    await expect(list).toContainText('taken');
    await expect(list).toContainText('Paid');
    await shot(page, 'again-list');
    await list.getByRole('button', { name: `Look at #${twice.orderNumber}` }).click();
    const bill = page.getByRole('complementary', { name: 'Order' });
    await expect(bill).toContainText('On hold');
    await expect(bill.getByRole('note')).toContainText('A manager settles it in HQ');
    // Nothing on it can be used, and a second card payment least of all.
    await expect(bill.getByRole('button', { name: /^Pay / })).toHaveCount(0);
    await expect(bill.getByRole('button', { name: 'Move or hand over' })).toBeDisabled();
    await page.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    await expect(
      page.getByRole('button', { name: new RegExp(`^${items.espresso.name}`) }),
    ).toBeDisabled();
    await shot(page, 'again-bill');
    const headers = await headersFor(first, 'Marco Rossi', '1234');
    for (const b of [twice, once]) {
      const refused = await request.post(`${first.url}/api/v1/orders/${b.id}/payments`, {
        headers,
        data: {
          method: 'card',
          version: b.version,
          amountMinor: b.balanceMinor,
          tipMinor: 0,
          reference: 'C3D4',
        },
      });
      expect(refused.status()).toBe(409);
    }
    await bill.getByRole('button', { name: 'Floor' }).click();

    // HQ: the payment the old PC took is there, with the bill and the amount.
    const hq = await (await browser.newContext()).newPage();
    hq.setDefaultTimeout(60_000);
    await hq.goto('/login');
    await hq.getByLabel('Email').fill(OWNER.email);
    await hq.getByLabel('Password').fill(OWNER.password);
    await hq.getByRole('button', { name: 'Sign in' }).click();
    await expect(hq.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await hq.goto('/devices/sync');
    const row = hq
      .getByRole('table', { name: 'Waiting changes' })
      .getByRole('row', { name: new RegExp(`Payment of .* on bill #${twice.orderNumber}`) });
    await expect(row).toBeVisible();
    await shot(hq, 'again-hq');
    await row.getByRole('button', { name: /^Keep Tably’s version/ }).click();
    const dialog = hq.getByRole('dialog', { name: 'Keep Tably’s version' });
    await dialog.getByLabel('Reason').fill('Given back on the card machine');
    await shot(hq, 'again-hq-keep');
    await dialog.getByRole('button', { name: 'Keep Tably’s version' }).click();
    await expect(dialog).toBeHidden();
    await expect(hq.getByText('Every change from your Relays has been applied.')).toBeVisible();
    const settled = hq.getByRole('table', { name: 'Recently settled' });
    await expect(settled).toContainText('Given back on the card machine');
    await expect(settled).toContainText('Tably’s version kept by');
    await hq.context().close();

    // The till hears of it by itself.
    await expect(notice).toBeHidden({ timeout: 30_000 });
    const again = await signIn(first, 'Marco Rossi', '1234');
    for (const b of [twice, once])
      expect(await read(again, b)).toMatchObject({ status: 'paid', balanceMinor: 0 });
  } finally {
    await first.remove();
    await second.remove();
    for (const id of devices)
      await request.delete(`${API}/devices/${id}`, { headers: owner }).catch(() => null);
    for (const id of tableIds)
      await request
        .patch(`${API}/tables/${id}`, { headers: owner, data: { isActive: false } })
        .catch(() => null);
  }
});
