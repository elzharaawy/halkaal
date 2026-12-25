import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';

// HQ: the list and the staff limit; the terminal: a discount within it, one above it with a PIN; HQ: the report and the inbox.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

test('add a discount in HQ, give it on the terminal, and see it in the report and the inbox', async ({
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
  const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
  const businessId = locations.find((l: { id: string }) => l.id === locationId).businessId;
  const tag = Date.now().toString(36);
  const small = `Friend ${tag}`;
  const large = `Mistake ${tag}`;

  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.goto('/menu/discounts');
  const main = page.getByRole('main');
  for (const [name, value] of [
    [small, '10'],
    [large, '50'],
  ] as const) {
    await main.getByRole('button', { name: 'Add discount' }).click();
    const add = page.getByRole('dialog', { name: 'Add a discount' });
    await add.getByLabel('Name').fill(name);
    await add.getByLabel('How much, in %').fill(value);
    await add.getByRole('button', { name: 'Add discount' }).click();
    await expect(add).toBeHidden();
  }
  await expect(main.getByRole('row').filter({ hasText: large })).toContainText('Needs a manager');
  await expect(main.getByRole('row').filter({ hasText: small })).toContainText('within the limit');
  await shot(page, 'hq-discounts');

  const table = await (
    await request.post(`${API}/locations/${locationId}/tables`, {
      headers: owner,
      data: { name: `Disc ${tag}`, area: 'E2E room', seats: 4, posX: 60, posY: 30 },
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
    await page.getByRole('button', { name: new RegExp(`^Table Disc ${tag}, open order`) }).click();
    const aside = page.getByRole('complementary', { name: 'Order' });
    await expect(aside).toContainText('Total$52.26'); // $48.00 and its tax

    // 10% of the bill: Marco may.
    await aside.getByRole('button', { name: 'Discount' }).click();
    const dialog = page.getByRole('dialog', { name: 'Discount' });
    await dialog.getByRole('radio', { name: new RegExp(small) }).click();
    await expect(dialog.getByRole('region', { name: 'The bill after it' })).toContainText('−$4.80');
    await shot(page, 'terminal-discount');
    await dialog.getByRole('button', { name: 'Give $4.80 off' }).click();
    await expect(dialog).toBeHidden();
    await expect(aside.getByTestId('discount-row')).toContainText(`${small} 10% · Marco Rossi`);
    await expect(aside).toContainText('Subtotal$48.00');
    await expect(aside).toContainText('Total$47.04'); // $43.20 and its tax, rounded per line
    await shot(page, 'terminal-discount-applied');
    await aside.getByRole('button', { name: `Remove ${small} 10%` }).click();
    await expect(aside).toContainText('Total$52.26');

    // Half off the tiramisu: a reason and Ana's PIN.
    await aside.getByRole('button', { name: 'Discount' }).click();
    await dialog.getByRole('radio', { name: /E2E Tiramisu/ }).click();
    await dialog.getByRole('radio', { name: new RegExp(large) }).click();
    await dialog.getByRole('button', { name: 'Give $5.00 off' }).click();
    const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
    await approve.getByRole('radio', { name: 'Food was cold' }).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await shot(page, 'terminal-discount-approval');
    await approve.getByRole('button', { name: 'Approve $5.00 off' }).click();
    await expect(approve).toBeHidden();
    await expect(aside.getByTestId('discount-row')).toContainText('−$5.00');

    await aside.getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await page.getByRole('button', { name: 'Receipt' }).click();
    await expect(page.getByRole('article', { name: 'Receipt' })).toContainText(
      `${large} 50%, E2E Tiramisu−$5.00`,
    );

    await page.goto('/reports/operations/discounts?range=7d');
    const row = main.getByRole('row').filter({ hasText: `#${order.orderNumber}` });
    await expect(row).toContainText('E2E Tiramisu');
    await expect(row).toContainText('Ana Costa');
    await expect(main).toContainText('equals account 4900 in the books');
    await shot(page, 'hq-discounts-report');
    await page.goto('/orders/audit');
    await expect(
      main.getByRole('row').filter({ hasText: `${large} 50% on E2E Tiramisu` }),
    ).toContainText('Food was cold');
  } finally {
    await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
    const { discounts } = await (
      await request.get(`${API}/businesses/${businessId}/discounts`, {
        headers: owner,
      })
    ).json();
    for (const d of (discounts ?? []).filter((x: { name: string }) => x.name.endsWith(tag)))
      await request.put(`${API}/discounts/${d.id}`, {
        headers: owner,
        data: { ...d, id: undefined, isActive: false },
      });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
