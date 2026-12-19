import { expect, test, type APIRequestContext } from '@playwright/test';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = 'http://localhost:5175/terminal/';
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const money = (minor: number) => `$${(minor / 100).toFixed(2)}`;

/** Our own table with Lasagne x2 and a Tiramisu sent to the kitchen, as Marco. */
async function sentOrder(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const device = { 'x-device-token': TERMINAL_TOKEN };
  const me = await (await request.get(`${API}/terminal/device`, { headers: device })).json();
  const { staff } = await (await request.get(`${API}/terminal/staff`, { headers: device })).json();
  const marco = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi');
  const token = await (
    await request.post(`${API}/auth/pin-login`, {
      headers: device,
      data: { membershipId: marco.membershipId, pin: '1234' },
    })
  ).json();
  const headers = { authorization: `Bearer ${token.accessToken}` };
  const menu = await (
    await request.get(`${API}/locations/${me.locationId}/menu`, { headers })
  ).json();
  const items: { id: string; name: string }[] = menu.categories.flatMap(
    (c: { items: unknown[] }) => c.items,
  );
  const id = (name: string) => items.find((i) => i.name === name)!.id;
  // Cash needs an open drawer: open one if the location has none.
  const open = await (
    await request.get(`${API}/locations/${me.locationId}/shift`, { headers: owner })
  ).json();
  if (!open.shift)
    await request.post(`${API}/locations/${me.locationId}/shifts`, {
      headers: owner,
      data: { openingFloatMinor: 15_000 },
    });
  const name = `Ref ${Date.now().toString(36)}`;
  const table = await (
    await request.post(`${API}/locations/${me.locationId}/tables`, {
      headers: owner,
      data: { name, area: 'E2E room', seats: 4, posX: 60, posY: 60 },
    })
  ).json();
  let order = await (
    await request.post(`${API}/orders`, {
      headers,
      data: { locationId: me.locationId, type: 'dine_in', tableId: table.id, covers: 2 },
    })
  ).json();
  for (const [item, quantity] of [
    ['Lasagne al forno', 2],
    ['Tiramisu', 1],
  ] as const)
    order = await (
      await request.post(`${API}/orders/${order.id}/lines`, {
        headers,
        data: { version: order.version, menuItemId: id(item), quantity, course: 1 },
      })
    ).json();
  order = (
    await (
      await request.post(`${API}/orders/${order.id}/send`, {
        headers,
        data: { version: order.version },
      })
    ).json()
  ).order;
  return { name, order, table, owner, headers };
}

test('a manager approves a void, then part of the paid bill is refunded to cash', async ({
  page,
  request,
}) => {
  const { name, order, table, owner, headers } = await sentOrder(request);
  const tiramisu = order.lines.find((l: { name: string }) => l.name === 'Tiramisu');
  const lasagne = order.lines.find((l: { name: string }) => l.name === 'Lasagne al forno');

  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your 4-digit PIN' }).focus();
  await page.keyboard.type('1234');
  await page.getByRole('tab', { name: 'E2E room' }).click();
  await page.getByRole('button', { name: new RegExp(`^Table ${name}, open order`) }).click();

  // Void the tiramisu: Marco needs Ana (manager) to approve with her PIN.
  const panel = page.getByRole('complementary', { name: 'Order' });
  await panel.getByText('Tiramisu').click();
  await page.getByRole('button', { name: 'Void item' }).click();
  const dialog = page.getByRole('dialog', { name: 'Manager approval needed' });
  await expect(dialog).toContainText(`Void 1× Tiramisu (${money(tiramisu.grossMinor)})`);
  await dialog.getByRole('radio', { name: 'Kitchen error' }).click();
  await dialog.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await page.keyboard.type('0000');
  await dialog.getByRole('button', { name: 'Approve void' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Incorrect PIN');
  await dialog.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await page.keyboard.type('4321');
  await dialog.getByRole('button', { name: 'Approve void' }).click();
  await expect(dialog).toBeHidden();
  await expect(panel).toContainText('Void: Kitchen error · approved by Ana Costa');

  // Pay the lasagne by card (through the API: the payment screens have their own test).
  const now = await (await request.get(`${API}/orders/${order.id}`, { headers })).json();
  expect(now.totalMinor).toBe(lasagne.grossMinor);
  await request.post(`${API}/orders/${order.id}/payments`, {
    headers,
    data: { method: 'card', amountMinor: now.totalMinor, version: now.version },
  });

  // Closed bills: refund one of the two lasagne to cash.
  await page.getByRole('button', { name: 'Floor' }).click();
  await page.getByRole('button', { name: 'Closed bills' }).click();
  await page.getByRole('button', { name: `Table ${name}, ${money(now.totalMinor)}` }).click();
  await page
    .getByRole('group', { name: 'Refund Lasagne al forno' })
    .getByRole('button', { name: 'More' })
    .click();
  const one = Math.round(lasagne.unitPriceMinor * (1 + lasagne.taxRatePpm / 1_000_000));
  await expect(page.getByLabel('Refund amount')).toHaveText(money(one));
  await page.getByRole('button', { name: `Refund ${money(one)}` }).click();
  const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
  await approve.getByRole('radio', { name: 'Customer complaint' }).click();
  await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await page.keyboard.type('4321');
  await approve.getByRole('button', { name: 'Approve refund' }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText(
    `${money(one)} refunded to cash`,
  );

  await page.getByRole('button', { name: 'Receipt' }).click();
  const receipt = page.getByRole('article', { name: 'Receipt' });
  await expect(receipt).toContainText(`Refund · Cash−${money(one)}`);
  await expect(receipt).toContainText('Customer complaint · approved by Ana Costa');
  await expect(receipt).toContainText(`Refunded−${money(one)}`);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'Closed bills today' })).toBeVisible();

  // Tidy up: bump the ticket and retire the table.
  const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
  for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
    await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
});
