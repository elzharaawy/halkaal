import { expect, test, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import { closeOpenDrawer } from './drawer';
import { E2E_CATEGORY, e2eMenu } from './menu';
import { backdateRelay } from './purge';
import { buildRelayApps, RelayProcess } from './relay-process';

/**
 * A tablet and a kitchen screen paired on a real Relay and revoked in HQ (docs/relay-plan.md §4): each says so and shows its
 * pairing screen, another tablet goes on with the bill, and the same tablet can be paired again. While the Relay is without
 * internet the device keeps working, and HQ says that.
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
/** The code pad has an alert of its own, for a wrong code. */
const revokedOn = (page: Page) => page.getByRole('alert').filter({ hasText: 'revoked in HQ' });
/** A tablet or screen of its own: nothing kept from another one. */
const newScreen = async (browser: Browser) => {
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(60_000);
  return page;
};

test('a tablet and a kitchen screen revoked in HQ stop on the Relay, and nothing else does', async ({
  page: hq,
  browser,
  request,
}) => {
  test.setTimeout(300_000);
  hq.setDefaultTimeout(60_000);
  const started = new Date();
  const stamp = Date.now().toString(36);
  const [bar, garden, pass] = [`Bar ${stamp}`, `Garden ${stamp}`, `Pass ${stamp}`];
  const relay = new RelayProcess(PORT);
  const devices: string[] = [];
  const screens: Page[] = [];
  let owner: Record<string, string> = {};
  let tableId = '';

  /** "Add a tablet" on the venue PC: the address in its QR code. */
  const addTablet = async (name: string, kind: 'terminal' | 'kds') => {
    const { staff } = await (
      await request.get(`${relay.url}/api/v1/terminal/staff`, {
        headers: { 'x-device-token': TERMINAL_TOKEN },
      })
    ).json();
    const ana = staff.find((s: { displayName: string }) => s.displayName === 'Ana Costa');
    await request.post(`${relay.url}/relay/console/sign-in`, {
      data: { membershipId: ana.membershipId, pin: '4321' },
    });
    const code = await request.post(`${relay.url}/relay/tablet-codes`, { data: { name, kind } });
    expect(code.ok(), await code.text()).toBe(true);
    return `${relay.url}/${kind === 'kds' ? 'kds' : 'terminal'}/?pair=${(await code.json()).code}`;
  };
  const signIn = async (tablet: Page) => {
    await tablet.getByRole('button', { name: /Marco Rossi/ }).click();
    await tablet.getByRole('group', { name: 'Enter your PIN' }).focus();
    await tablet.keyboard.type('1234');
    await tablet.keyboard.press('Enter');
  };
  /** Revoke it on HQ's page, and what HQ asked first. */
  const revoke = async (name: string) => {
    await hq.goto('/devices');
    let asked = '';
    hq.once('dialog', (d) => {
      asked = d.message();
      void d.accept();
    });
    await hq.getByRole('button', { name: `Revoke ${name}`, exact: true }).click();
    await expect(row(name)).toContainText('Revoked');
    return asked;
  };
  const row = (name: string) => hq.getByRole('row').filter({ hasText: name });

  try {
    const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
    owner = { authorization: `Bearer ${login.accessToken}` };
    const { locationId } = await (
      await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
    ).json();
    await closeOpenDrawer(request, API, owner, locationId);
    const items = await e2eMenu(request, API, owner, locationId);
    const room = `Revoked ${stamp}`;
    const table = await request.post(`${API}/locations/${locationId}/tables`, {
      headers: owner,
      data: { name: room, area: room, seats: 2, posX: 50, posY: 40 },
    });
    expect(table.ok(), await table.text()).toBe(true);
    tableId = (await table.json()).id;
    buildRelayApps(['terminal', 'kds']);
    await relay.start();
    devices.push(await relay.pair(request, owner, locationId));

    for (const [name, kind] of [
      [bar, 'terminal'],
      [garden, 'terminal'],
      [pass, 'kds'],
    ] as const) {
      const screen = await newScreen(browser);
      screens.push(screen);
      await screen.goto(await addTablet(name, kind));
    }
    const [barTablet, gardenTablet, passScreen] = screens as [Page, Page, Page];
    await expect(
      passScreen.getByRole('heading', { name: 'Pair this kitchen display' }),
    ).toHaveCount(0);
    await relay.sent();

    // A bill on the bar's tablet, in the kitchen.
    await signIn(barTablet);
    await barTablet.getByRole('tab', { name: room }).click();
    await barTablet.getByRole('button', { name: `Table ${room}, free` }).click();
    await barTablet.getByRole('button', { name: `Open table ${room}` }).click();
    await barTablet.getByRole('button', { name: '2', exact: true }).click();
    await barTablet.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    await barTablet.getByRole('button', { name: new RegExp(`^${items.lasagne.name}`) }).click();
    await barTablet.getByRole('button', { name: /Send to kitchen \(1\)/ }).click();
    await expect(barTablet.getByRole('button', { name: /^Send to kitchen/ })).toBeDisabled();

    // ── Revoked while somebody works on it ────────────────────────────────────
    await hq.goto('/login');
    await hq.getByLabel('Email').fill(OWNER.email);
    await hq.getByLabel('Password').fill(OWNER.password);
    await hq.getByRole('button', { name: 'Sign in' }).click();
    await expect(hq.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    expect(await revoke(bar)).toBe(
      `Revoke ${bar}? It will be signed out within a minute. Orders it has saved stay on the Relay.`,
    );
    await revoke(pass);

    for (const [screen, what, heading] of [
      [barTablet, 'tablet', 'Pair this terminal'],
      [passScreen, 'screen', 'Pair this kitchen display'],
    ] as const) {
      await expect(revokedOn(screen)).toContainText(`This ${what} was revoked in HQ.`);
      await expect(screen.getByRole('heading', { name: heading })).toBeVisible();
      await shot(screen, `revoked-${what}`);
      // It still says why after a restart of the device.
      await screen.reload();
      await expect(revokedOn(screen)).toContainText(`This ${what} was revoked in HQ.`);
    }
    await expect(async () => {
      await hq.reload();
      await expect(row(bar)).not.toContainText('Stops within a minute', { timeout: 1_000 });
    }).toPass({ timeout: 60_000 });
    await shot(hq, 'revoked-hq');

    // The other tablet goes on with the bill.
    await signIn(gardenTablet);
    await gardenTablet.getByRole('tab', { name: room }).click();
    await gardenTablet.getByRole('button', { name: new RegExp(`^Table ${room}, `) }).click();
    const bill = gardenTablet.getByRole('complementary', { name: 'Order' });
    await expect(bill).toContainText(items.lasagne.name);
    await expect(gardenTablet.getByRole('button', { name: /^Pay / })).toBeEnabled();

    // And the bar's tablet is paired again with a new code.
    const again = `${bar} again`;
    await barTablet.goto(await addTablet(again, 'terminal'));
    await expect(barTablet.getByRole('button', { name: /Marco Rossi/ })).toBeVisible();
    await expect(revokedOn(barTablet)).toHaveCount(0);
    await relay.sent();

    // ── The Relay without internet ────────────────────────────────────────────
    await relay.stop();
    await relay.start({ cut: true });
    await backdateRelay(locationId, 3, started);
    expect(await revoke(again)).toMatch(
      /is offline: this device keeps working until the Relay is back online\./,
    );
    await expect(row(again)).toContainText('Keeps working until the Relay is back online');
    await shot(hq, 'revoked-hq-offline');
    await barTablet.reload();
    await signIn(barTablet);
    await expect(barTablet.getByRole('tab', { name: room })).toBeVisible();

    await relay.stop();
    await relay.start();
    await expect(revokedOn(barTablet)).toContainText('This tablet was revoked in HQ.');
    await expect(gardenTablet.getByRole('button', { name: /^Pay / })).toBeEnabled();
  } finally {
    for (const screen of screens) await screen.context().close();
    // The bill is taken off the Relay, then the location is the cloud's again.
    try {
      if (!relay.running) await relay.start();
      const url = `${relay.url}/api/v1`;
      const device = { 'x-device-token': TERMINAL_TOKEN };
      const { staff } = await (
        await request.get(`${url}/terminal/staff`, { headers: device })
      ).json();
      const ana = staff.find((s: { displayName: string }) => s.displayName === 'Ana Costa');
      const signedIn = await request.post(`${url}/auth/pin-login`, {
        headers: device,
        data: { membershipId: ana.membershipId, pin: '4321' },
      });
      const headers = {
        ...device,
        authorization: `Bearer ${(await signedIn.json()).accessToken}`,
      };
      const { locationId } = await (
        await request.get(`${url}/terminal/device`, { headers: device })
      ).json();
      const floor = await (
        await request.get(`${url}/locations/${locationId}/floor`, { headers })
      ).json();
      const open = floor.tables.find((t: { id: string }) => t.id === tableId)?.order;
      if (open) {
        const order = await (await request.get(`${url}/orders/${open.id}`, { headers })).json();
        for (const line of order.lines)
          await request.delete(`${url}/orders/${open.id}/lines/${line.id}?reason=e2e`, { headers });
        await request.post(`${url}/orders/${open.id}/cancel`, { headers, data: {} });
      }
      await relay.sent();
    } catch {
      // Best effort: the table below is taken away either way.
    }
    await relay.remove();
    const { devices: listed } = await (
      await request.get(`${API}/devices`, { headers: owner })
    ).json();
    for (const d of listed as { id: string; name: string; revokedAt: string | null }[])
      if (!d.revokedAt && (devices.includes(d.id) || d.name.includes(stamp)))
        await request.delete(`${API}/devices/${d.id}`, { headers: owner }).catch(() => null);
    if (tableId)
      await request
        .patch(`${API}/tables/${tableId}`, { headers: owner, data: { isActive: false } })
        .catch(() => null);
  }
});
