import { expect, test, type APIRequestContext } from '@playwright/test';

const API = process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`;
const TERMINAL = 'http://localhost:5175/terminal/';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

async function ownerHeaders(request: APIRequestContext) {
  const login = await request.post(`${API}/api/v1/auth/login`, { data: OWNER });
  return { authorization: `Bearer ${(await login.json()).accessToken}` };
}

test('take an order at a table: modifiers, seats, courses, send to the kitchen', async ({
  page,
  request,
}) => {
  const headers = await ownerHeaders(request);
  const { locations } = await (await request.get(`${API}/api/v1/locations`, { headers })).json();
  const locationId: string = locations[0].id;
  // A table of our own, so the test can be re-run against the same database.
  const name = `E2E ${Date.now().toString(36)}`;
  const table = await (
    await request.post(`${API}/api/v1/locations/${locationId}/tables`, {
      headers,
      data: { name, area: 'E2E room', seats: 4, posX: 50, posY: 50 },
    })
  ).json();

  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your 4-digit PIN' }).focus();
  await page.keyboard.type('0000');
  await expect(page.getByRole('alert').filter({ hasText: /incorrect/i })).toBeVisible();
  await page.keyboard.type('1234');

  // Floor plan: open our table for two guests.
  await page.getByRole('tab', { name: 'E2E room' }).click();
  await page.getByRole('button', { name: `Table ${name}, free` }).click();
  await page.getByRole('button', { name: `Open table ${name}` }).click();
  await page.getByRole('button', { name: '2', exact: true }).click();
  await expect(page.getByRole('heading', { name: `Table ${name}` })).toBeVisible();

  // A plain item goes straight on.
  await page.getByRole('tab', { name: 'Starters' }).click();
  await page.getByRole('button', { name: /^Bruschetta/ }).click();
  const order = page.getByRole('complementary', { name: 'Order' });
  await expect(order.getByText('Bruschetta')).toBeVisible();

  // An item with required options asks first.
  await page.getByRole('tab', { name: 'Mains' }).click();
  await page.getByRole('button', { name: /^Cacio e pepe/ }).click();
  const add = page.getByRole('button', { name: /^Add to order ·/ });
  await expect(add).toBeDisabled();
  await page.getByRole('button', { name: /^Large/ }).click();
  await page.getByRole('button', { name: /^Fresh chilli/ }).click();
  await expect(add).toHaveText('Add to order · $23.00');
  await add.click();
  await expect(order.getByText('Large, Fresh chilli')).toBeVisible();
  // $9.00 + $23.00 = $32.00, plus 8.875% tax per line ($0.80 + $2.04)
  await expect(order.getByText('$32.00', { exact: true })).toBeVisible();
  await expect(order.getByText('$2.84', { exact: true })).toBeVisible();
  await expect(order.getByText('$34.84', { exact: true })).toBeVisible();
  await expect(order.getByText('Tax 8.875%', { exact: true })).toBeVisible();
  await expect(order.getByText('VAT')).toHaveCount(0);

  // Seat 2, and course 2 ("Mains") for the tiramisu.
  await page.getByRole('group', { name: 'Seat' }).getByRole('button', { name: '2' }).click();
  await page.getByRole('group', { name: 'Course' }).getByRole('button', { name: 'Mains' }).click();
  await page.getByRole('tab', { name: 'Desserts' }).click();
  await page.getByRole('button', { name: /^Tiramisu/ }).click();
  await expect(order.getByRole('region', { name: 'Mains' })).toContainText('Tiramisu');
  await expect(order.getByRole('region', { name: 'Mains' })).toContainText('Seat 2');
  await expect(order.getByText('$45.73', { exact: true })).toBeVisible();

  // Send: kitchen items share one ticket; the drink goes to the bar.
  await page.getByRole('tab', { name: 'Drinks' }).click();
  await page.getByRole('button', { name: /^Espresso/ }).click();
  await page.getByRole('button', { name: /Send to kitchen \(4\)/ }).click();
  await expect(order.getByRole('status')).toHaveText('Sent 4 items to the kitchen');
  await expect(page.getByRole('button', { name: /^Send to kitchen/ })).toBeDisabled();

  // The server agrees: one order, two tickets (kitchen + bar), all lines sent.
  const floor = await (
    await request.get(`${API}/api/v1/locations/${locationId}/floor`, { headers })
  ).json();
  const orderId = floor.tables.find((t: { id: string }) => t.id === table.id).order.id;
  const saved = await (await request.get(`${API}/api/v1/orders/${orderId}`, { headers })).json();
  expect(saved.lines.every((l: { status: string }) => l.status === 'sent')).toBe(true);
  expect(new Set(saved.lines.map((l: { ticketId: string }) => l.ticketId)).size).toBe(2);
  expect(saved.totalMinor).toBe(5009);

  // A sent line cannot be edited: staff can only ask a manager to void it.
  await order.getByText('Bruschetta').click();
  await page.getByRole('button', { name: 'Void item' }).click();
  const voidDialog = page.getByRole('dialog', { name: 'Manager approval needed' });
  await expect(voidDialog).toBeVisible();
  // The bill is unpaid, so the note says the void posts nothing (not "a reversal").
  await expect(voidDialog).toContainText('posts nothing to the ledger');
  await expect(voidDialog).not.toContainText('reversal');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Back on the floor the table is in "My tables" with its total; clean up through the manager API.
  await page.getByRole('button', { name: 'Floor' }).click();
  await expect(page.getByRole('button', { name: `Table ${name}, open order` })).toBeVisible();
  await expect(
    page.getByRole('complementary', { name: 'My tables' }).getByRole('button', { name }),
  ).toContainText('$50.09');
  for (const line of saved.lines) {
    await request.delete(`${API}/api/v1/orders/${orderId}/lines/${line.id}?reason=e2e`, {
      headers,
    });
  }
  const voided = await (await request.get(`${API}/api/v1/orders/${orderId}`, { headers })).json();
  expect(
    (
      await request.post(`${API}/api/v1/orders/${orderId}/cancel`, {
        headers,
        data: { version: voided.version },
      })
    ).ok(),
  ).toBe(true);
  await request.patch(`${API}/api/v1/tables/${table.id}`, { headers, data: { isActive: false } });
});
