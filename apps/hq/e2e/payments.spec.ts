import { expect, test, type APIRequestContext } from '@playwright/test';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = 'http://localhost:5175/terminal/';
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

interface MenuItem {
  id: string;
  name: string;
  priceMinor: number;
}

/** A table of our own with an order sent to the kitchen: seat 1, seat 2 and a shared starter. */
async function seatedOrder(request: APIRequestContext) {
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
  const items: MenuItem[] = menu.categories.flatMap((c: { items: MenuItem[] }) => c.items);
  const find = (name: string) => items.find((i) => i.name === name)!;

  // Cash needs an open drawer: open one if the location has none.
  const open = await (
    await request.get(`${API}/locations/${me.locationId}/shift`, { headers: owner })
  ).json();
  if (!open.shift)
    await request.post(`${API}/locations/${me.locationId}/shifts`, {
      headers: owner,
      data: { openingFloatMinor: 15_000 },
    });
  const name = `Pay ${Date.now().toString(36)}`;
  const table = await (
    await request.post(`${API}/locations/${me.locationId}/tables`, {
      headers: owner,
      data: { name, area: 'E2E room', seats: 4, posX: 30, posY: 30 },
    })
  ).json();
  let order = await (
    await request.post(`${API}/orders`, {
      headers,
      data: { locationId: me.locationId, type: 'dine_in', tableId: table.id, covers: 2 },
    })
  ).json();
  for (const [item, seat] of [
    ['Lasagne al forno', 1],
    ['Tiramisu', 2],
    ['Bruschetta', null],
  ] as const) {
    order = await (
      await request.post(`${API}/orders/${order.id}/lines`, {
        headers,
        data: { version: order.version, menuItemId: find(item).id, seat, course: 1 },
      })
    ).json();
  }
  order = (
    await (
      await request.post(`${API}/orders/${order.id}/send`, {
        headers,
        data: { version: order.version },
      })
    ).json()
  ).order;
  return { name, order, table, owner };
}

const money = (minor: number) => `$${(minor / 100).toFixed(2)}`;

test('split by seat: seat 1 pays cash with change, seat 2 by card, then the receipt', async ({
  page,
  request,
}) => {
  const { name, order, table, owner } = await seatedOrder(request);

  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your 4-digit PIN' }).focus();
  await page.keyboard.type('1234');
  await page.getByRole('tab', { name: 'E2E room' }).click();
  await page.getByRole('button', { name: new RegExp(`^Table ${name}, open order`) }).click();

  const panel = page.getByRole('complementary', { name: 'Order' });
  await expect(panel.getByRole('button', { name: `Pay ${money(order.totalMinor)}` })).toBeVisible();
  await panel.getByRole('button', { name: 'Split bill' }).click();

  await expect(
    page.getByRole('heading', { name: `Split bill · ${money(order.totalMinor)}` }),
  ).toBeVisible();
  const seat1 = page.getByRole('region', { name: 'Seat 1' });
  const seat2 = page.getByRole('region', { name: 'Seat 2' });
  await expect(seat1).toContainText('Lasagne al forno');
  await expect(seat1).toContainText('Bruschetta (½)');
  await expect(seat2).toContainText('Tiramisu');

  // Move the shared bruschetta to seat 2: tap it, then the seat.
  await seat1.getByRole('button', { name: /Bruschetta/ }).click();
  await seat2.getByRole('button', { name: 'Move here' }).click();
  await expect(seat1).not.toContainText('Bruschetta');
  await expect(seat2).toContainText(/Bruschetta(?! \()/);
  const seat1Total = (await seat1.locator('header').textContent())!.match(/\$[\d,.]+/)![0];

  // Seat 1 pays cash: $50 handed over.
  await seat1.getByRole('button', { name: 'Pay seat 1' }).click();
  await expect(page.getByLabel('Amount due', { exact: true })).toHaveText(seat1Total);
  await page.getByRole('button', { name: 'Cash', exact: false }).first().click();
  const pad = page.getByRole('group', { name: 'Cash tendered keypad' });
  await pad.getByRole('button', { name: '5', exact: true }).click();
  await pad.getByRole('button', { name: '0', exact: true }).click();
  await expect(page.getByLabel('Cash tendered', { exact: true })).toHaveText('$50.00');
  const due = Math.round(Number(seat1Total.replace(/[$,]/g, '')) * 100);
  await expect(page.getByLabel('Change due', { exact: true })).toHaveText(money(5000 - due));
  await page.getByRole('button', { name: 'Complete payment' }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText(
    `Change due${money(5000 - due)}`,
  );
  await page.getByRole('button', { name: 'Continue' }).click();

  // Back on the split: seat 1 is paid; seat 2 pays by card.
  await expect(seat1.getByText('Paid')).toBeVisible();
  await expect(seat1).toContainText('Cash ·');
  await seat2.getByRole('button', { name: 'Pay seat 2' }).click();
  const seat2Due = Math.round(
    Number(
      (await page.getByLabel('Amount due', { exact: true }).textContent())!.replace(/[$,]/g, ''),
    ) * 100,
  );
  // An 18% tip on seat 2, charged with it on the card machine.
  const tip = Math.round(seat2Due * 0.18);
  await page.getByRole('group', { name: 'Tip' }).getByRole('button', { name: /^18%/ }).click();
  await expect(page.getByLabel('Total with tip')).toHaveText(money(seat2Due + tip));
  await page.getByRole('button', { name: /^Card/ }).click();
  await expect(page.getByLabel('Charge', { exact: true })).toHaveText(money(seat2Due + tip));
  await page.getByLabel('Approval code (optional)').fill('AB 12-34');
  await expect(page.getByLabel('Approval code (optional)')).toHaveValue('AB1234');
  await page.getByRole('button', { name: 'Card approved' }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText('is paid in full');
  await expect(page.getByRole('main').getByRole('status')).toContainText(
    `Plus a ${money(tip)} tip`,
  );

  // The receipt: dollars, tax per rate, both payments.
  await page.getByRole('button', { name: 'Receipt' }).click();
  const receipt = page.getByRole('article', { name: 'Receipt' });
  await expect(receipt).toContainText(`Table ${name}`);
  await expect(receipt).toContainText(`Subtotal${money(order.subtotalMinor)}`);
  await expect(receipt).toContainText(`Tax 8.875%${money(order.taxMinor)}`);
  await expect(receipt).toContainText(`Total${money(order.totalMinor)}`);
  await expect(receipt).toContainText('Cash · Seat 1$50.00');
  await expect(receipt).toContainText('Card · Seat 2 · approval AB1234');
  await expect(receipt).toContainText(`Paid in full${money(order.totalMinor)}`);
  await expect(receipt).toContainText(`Tip${money(tip)}`);
  await expect(receipt).toContainText(`Total with tips${money(order.totalMinor + tip)}`);
  await expect(receipt).not.toContainText('VAT');
  await page.getByRole('button', { name: 'Done' }).click();

  // The table is free again.
  await expect(page.getByRole('button', { name: `Table ${name}, free` })).toBeVisible();
  // Tidy up: the kitchen still has the paid order's ticket; bump it, and retire the table.
  const kds = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
  const board = await (await request.get(`${API}/kds/board`, { headers: kds })).json();
  for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
    await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: kds });
  await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
});
