import { expect, test } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';
import { purgeTime } from './purge';

// A PIN is 4 to 6 digits (HQ gives them): signing in, clocking in and a manager's approval on the terminal. Working
// offline on a Relay, and the Relay's console, are in relay-offline.spec.ts.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

test('a 5-digit PIN signs in and clocks in, a 6-digit one approves', async ({ page, request }) => {
  test.setTimeout(120_000);
  const started = new Date();
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, headers, locationId);
  const tag = Date.now().toString(36);
  const made: string[] = [];
  const hire = async (displayName: string, roleKey: string, pin: string) => {
    const res = await request.post(`${API}/staff`, {
      headers,
      data: { displayName, roleKey, locationId, pin },
    });
    expect(res.ok(), await res.text()).toBe(true);
    made.push((await res.json()).membershipId);
  };
  const server = `Five ${tag}`;
  const manager = `Six ${tag}`;
  const tableName = `PIN ${tag}`;
  const table = await (
    await request.post(`${API}/locations/${locationId}/tables`, {
      headers,
      data: { name: tableName, area: 'E2E room', seats: 4, posX: 70, posY: 30 },
    })
  ).json();
  const order = await (
    await request.post(`${API}/orders`, {
      headers,
      data: { locationId, type: 'dine_in', tableId: table.id, covers: 2 },
    })
  ).json();
  try {
    await hire(server, 'staff', '24681');
    await hire(manager, 'manager', '135790');
    await request.post(`${API}/orders/${order.id}/lines`, {
      headers,
      data: { menuItemId: items.tiramisu.id, quantity: 1, course: 1 },
    });
    await request.post(`${API}/orders/${order.id}/send`, { headers, data: {} });

    await page.setViewportSize({ width: 1194, height: 834 });
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: new RegExp(server) }).click();
    const pad = page.getByRole('group', { name: 'Enter your PIN' });
    const signIn = pad.getByRole('button', { name: 'Sign in' });
    for (const d of '246') await pad.getByRole('button', { name: d, exact: true }).click();
    await expect(signIn).toBeDisabled();
    // Four digits are not sent off by themselves any more: there may be more to come.
    await pad.getByRole('button', { name: '8', exact: true }).click();
    await expect(signIn).toBeEnabled();
    await pad.getByRole('button', { name: '1', exact: true }).click();
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'terminal-pin.png') });
    await signIn.click();

    await page.getByRole('button', { name: 'Clock in / out' }).click();
    await page.getByRole('button', { name: /^Clock in at / }).click();
    await expect(page.getByRole('heading', { name: /^Clocked in since / })).toBeVisible();
    await page.getByRole('button', { name: 'Clock out' }).click();
    await page.getByRole('button', { name: 'Floor' }).click();

    await page.getByRole('tab', { name: 'E2E room' }).click();
    await page.getByRole('button', { name: new RegExp(`^Table ${tableName}, `) }).click();
    await page.getByRole('button', { name: 'Give the whole bill free' }).click();
    const dialog = page.getByRole('dialog', { name: 'Manager approval needed' });
    await dialog.getByRole('radio', { name: 'Regular guest' }).click();
    await dialog.getByRole('radio', { name: manager }).click();
    const theirs = dialog.getByRole('group', { name: `${manager} (Manager) PIN` });
    const approve = dialog.getByRole('button', { name: 'Approve and give free' });
    // The first four digits alone are a wrong PIN, twice: the pad starts empty each time.
    for (let i = 0; i < 2; i++) {
      await theirs.focus();
      await page.keyboard.type('1357');
      await approve.click();
      await expect(dialog.getByRole('alert')).toContainText(/incorrect/i);
      await expect(approve).toBeDisabled();
    }
    await theirs.focus();
    await page.keyboard.type('135790');
    if (process.env.SIDEBAR_SHOTS)
      await page.screenshot({ path: path.join(process.env.SIDEBAR_SHOTS, 'terminal-approve.png') });
    await approve.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: `Table ${tableName}, free` })).toBeVisible();
  } finally {
    const o = await (await request.get(`${API}/orders/${order.id}`, { headers })).json();
    if (o.status === 'open')
      await request.post(`${API}/orders/${order.id}/comps`, {
        headers,
        data: { version: o.version, reason: 'e2e' },
      });
    await request.patch(`${API}/tables/${table.id}`, { headers, data: { isActive: false } });
    for (const id of made) {
      await purgeTime(id, started);
      await request.patch(`${API}/staff/${id}`, { headers, data: { isActive: false } });
    }
  }
});
