import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { closeOpenDrawer } from './drawer';
import { e2eMenu } from './menu';

// The terminal: an item and then a whole bill given free, an expense paid from the drawer; HQ: the report and the list.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures for docs/design/08 sidebar: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

test('give an item and a bill free, pay an expense from the drawer, and see both in HQ', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  await closeOpenDrawer(request, API, owner, locationId);
  await request.post(`${API}/locations/${locationId}/shifts`, {
    headers: owner,
    data: { openingFloatMinor: 15_000 },
  });
  const name = `Free ${Date.now().toString(36)}`;
  const table = await (
    await request.post(`${API}/locations/${locationId}/tables`, {
      headers: owner,
      data: { name, area: 'E2E room', seats: 4, posX: 30, posY: 30 },
    })
  ).json();
  let order = await (
    await request.post(`${API}/orders`, {
      headers: owner,
      data: { locationId, type: 'dine_in', tableId: table.id, covers: 2 },
    })
  ).json();
  try {
    for (const [item, quantity] of [
      ['lasagne', 2],
      ['tiramisu', 1],
    ] as const)
      order = await (
        await request.post(`${API}/orders/${order.id}/lines`, {
          headers: owner,
          data: { menuItemId: items[item].id, quantity, course: 1 },
        })
      ).json();
    await request.post(`${API}/orders/${order.id}/send`, { headers: owner, data: {} });

    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'E2E room' }).click();
    await page.getByRole('button', { name: new RegExp(`^Table ${name}, open order`) }).click();
    const aside = page.getByRole('complementary', { name: 'Order' });
    await expect(aside).toContainText('Total$52.26'); // $48.00 and its tax

    // One of the two lasagnes, with a reason and Ana's PIN.
    await aside.getByRole('button', { name: /E2E Lasagne/ }).click();
    await page.getByRole('button', { name: 'Give free' }).click();
    const dialog = page.getByRole('dialog', { name: 'Manager approval needed' });
    await dialog.getByRole('button', { name: '1 free' }).click();
    await dialog.getByRole('radio', { name: 'Long wait' }).click();
    await dialog.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await shot(page, 'give-free');
    await dialog.getByRole('button', { name: 'Approve and give free' }).click();
    await expect(dialog).toBeHidden();
    await expect(aside).toContainText('1 complimentary');
    await expect(aside).toContainText('Free: Long wait · approved by Ana Costa');
    await expect(aside).toContainText('Total$31.58'); // $29.00: no tax on the free one
    await shot(page, 'free-item');

    // Then the rest of the bill: it closes with nothing to pay.
    await page.getByRole('button', { name: 'Give the whole bill free' }).click();
    await dialog.getByRole('radio', { name: 'Regular guest' }).click();
    await dialog.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await dialog.getByRole('button', { name: 'Approve and give free' }).click();
    await page.getByRole('tab', { name: 'E2E room' }).click();
    await expect(page.getByRole('button', { name: `Table ${name}, free` })).toBeVisible();

    // An expense from the drawer.
    await page.getByRole('button', { name: 'Cash drawer' }).click();
    await page.getByRole('button', { name: 'Cash out' }).click();
    const pad = page.getByRole('group', { name: 'Amount keypad' });
    for (const key of ['2', '5']) await pad.getByRole('button', { name: key, exact: true }).click();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('radio', { name: 'Repairs and maintenance' }).click();
    await page.getByLabel('Note').fill(`Tap washer ${name}`);
    await shot(page, 'terminal-expense');
    await page.getByRole('button', { name: 'Next' }).click();
    await dialog.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await dialog.getByRole('button', { name: 'Record expense' }).click();
    await expect(page.getByRole('region', { name: 'Drawer' })).toContainText(
      `Paid out (Expense: Repairs and maintenance · Tap washer ${name})−$25.00`,
    );

    // HQ: both are there.
    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await page.goto('/reports/operations/complimentary?range=7d');
    await expect(page.getByRole('heading', { name: 'Complimentary', exact: true })).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: `#${order.orderNumber}` });
    await expect(row.filter({ hasText: 'Long wait' })).toContainText('E2E Lasagne × 1');
    await expect(row.filter({ hasText: 'Long wait' })).toContainText('Ana Costa');
    await expect(row.filter({ hasText: 'Regular guest' })).toHaveCount(2);
    await expect(page.getByRole('region', { name: 'By item' })).toContainText('E2E Tiramisu');
    await expect(page.getByRole('region', { name: 'By staff member' })).toContainText(
      'Marco Rossi',
    );
    await shot(page, 'complimentary');
    await page.goto('/finance/expenses');
    await expect(page.getByRole('row').filter({ hasText: `Tap washer ${name}` })).toContainText(
      '$25.00',
    );
  } finally {
    await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
    await closeOpenDrawer(request, API, owner, locationId);
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
