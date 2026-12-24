import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';

// HQ: add a customer and open an account; the terminal: a bill on it, one over the limit with a PIN; HQ: paid, written off, deleted.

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

test('put bills on a customer account, take a payment, write off the rest and delete the customer', async ({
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
  const tag = Date.now().toString(36);
  const name = `Casey ${tag}`;
  const phone = `212555${String(Date.now()).slice(-4)}`;

  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.goto('/customers');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add customer' }).click();
  const add = page.getByRole('dialog', { name: 'Add customer' });
  await add.getByLabel('Name').fill(name);
  await add.getByLabel('Phone (optional)').fill(phone);
  await add.getByLabel(/They agreed that you keep/).check();
  await add.getByRole('button', { name: 'Add customer' }).click();
  await expect(add).toBeHidden();
  await main.getByRole('link', { name: `Open ${name}` }).click();
  await expect(main).toContainText('No bills yet');
  await main.getByRole('button', { name: 'Open an account' }).click();
  const open = page.getByRole('dialog', { name: `Open an account for ${name}` });
  await open.getByLabel('Limit in $').fill('30');
  await open.getByRole('button', { name: 'Open the account' }).click();
  await expect(open).toBeHidden();
  const profile = page.url();

  const orders: { id: string; orderNumber: number }[] = [];
  /** One tiramisu, sent: $10.89 with its tax; two, $21.78. */
  const sentOrder = async (quantity: number) => {
    const table = await (
      await request.post(`${API}/locations/${locationId}/tables`, {
        headers: owner,
        data: {
          name: `Cr${quantity} ${tag}`,
          area: 'E2E room',
          seats: 4,
          posX: 30 * quantity,
          posY: 60,
        },
      })
    ).json();
    tables.push(table.id);
    const order = await (
      await request.post(`${API}/orders`, {
        headers: owner,
        data: { locationId, type: 'dine_in', tableId: table.id, covers: 2 },
      })
    ).json();
    orders.push(order);
    await request.post(`${API}/orders/${order.id}/lines`, {
      headers: owner,
      data: { menuItemId: items.tiramisu.id, quantity, course: 1 },
    });
    await request.post(`${API}/orders/${order.id}/send`, { headers: owner, data: {} });
  };
  const tables: string[] = [];
  try {
    await sentOrder(2);
    await sentOrder(1);

    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your 4-digit PIN' }).focus();
    await page.keyboard.type('1234');
    const aside = page.getByRole('complementary', { name: 'Order' });
    const toPay = async (quantity: number) => {
      await page.getByRole('tab', { name: 'E2E room' }).click();
      await page
        .getByRole('button', { name: new RegExp(`^Table Cr${quantity} ${tag}, open order`) })
        .click();
    };

    // $21.78 of a $30.00 limit: Marco may.
    await toPay(2);
    await aside.getByRole('button', { name: 'Customer' }).click();
    const whose = page.getByRole('dialog', { name: 'Whose bill is it?' });
    await whose.getByLabel('Search customers').fill(tag);
    await whose.getByRole('radio', { name: new RegExp(name) }).click();
    await whose.getByRole('button', { name: 'Add to the bill' }).click();
    await expect(whose).toBeHidden();
    await expect(aside).toContainText(name);
    await shot(page, 'terminal-customer');
    await aside.getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('button', { name: /^Guest credit/ }).click();
    const panel = page.getByLabel('Guest credit', { exact: true });
    await panel.getByRole('radio', { name: new RegExp(name) }).click();
    await expect(panel).toContainText('Left after this$8.22');
    await expect(panel).toContainText(`Phone ends ${phone.slice(-4)} · owes $0.00`);
    await shot(page, 'terminal-guest-credit');
    await panel.getByRole('button', { name: `Put $21.78 on Casey's account` }).click();
    await expect(page.getByText(`$21.78 put on ${name}'s account`)).toBeVisible();
    await page.getByRole('button', { name: 'Receipt' }).click();
    await expect(page.getByRole('article', { name: 'Receipt' })).toContainText(
      'To pay later$21.78',
    );
    await shot(page, 'terminal-credit-receipt');

    // $10.89 more goes over it: Ana's PIN.
    await page.goto(TERMINAL);
    const pin = page.getByRole('button', { name: /Marco Rossi/ });
    const room = page.getByRole('tab', { name: 'E2E room' });
    await expect(pin.or(room).first()).toBeVisible();
    if (await pin.isVisible().catch(() => false)) {
      await pin.click();
      await page.getByRole('group', { name: 'Enter your 4-digit PIN' }).focus();
      await page.keyboard.type('1234');
    }
    await toPay(1);
    await aside.getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('button', { name: /^Guest credit/ }).click();
    await panel.getByLabel('Search customers').fill(tag);
    await panel.getByRole('radio', { name: new RegExp(name) }).click();
    await expect(panel).toContainText('Over the limit by$2.67');
    await panel.getByRole('button', { name: `Put $10.89 on Casey's account` }).click();
    const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
    await expect(approve).toContainText('It goes over the $30.00 limit.');
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await shot(page, 'terminal-guest-credit-approval');
    await approve.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText(`$10.89 put on ${name}'s account`)).toBeVisible();

    // HQ: over the limit, then $25.00 paid by bank.
    await page.goto('/guest-credit?filter=over');
    const row = main.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('$32.67');
    await expect(row).toContainText('Over the limit');
    await page.goto('/guest-credit');
    await shot(page, 'hq-guest-credit');
    await row.getByRole('link', { name: `Record payment of ${name}` }).click();
    const pay = page.getByRole('dialog', { name: `Record payment: ${name}` });
    await pay.getByLabel('Amount').fill('25');
    await expect(pay).toContainText('Still owed after this$7.67');
    await shot(page, 'hq-guest-credit-payment');
    await pay.getByRole('button', { name: 'Record $25.00' }).click();
    await expect(pay).toBeHidden();

    await page.goto(profile);
    await expect(
      main.getByRole('row').filter({ hasText: `#${orders[0]!.orderNumber}` }),
    ).toContainText('Guest credit');
    await shot(page, 'hq-customer');
    await expect(main.getByRole('button', { name: 'Delete customer' })).toBeDisabled();
    await main.getByRole('button', { name: 'Write off' }).click();
    const off = page.getByRole('dialog', { name: `Write off what ${name} owes` });
    await expect(off.getByLabel('Amount')).toHaveValue('7.67');
    await off.getByLabel('Reason').fill('E2E');
    await off.getByRole('button', { name: 'Write off' }).click();
    await expect(off).toBeHidden();
    await page.goto('/customers');
    await shot(page, 'hq-customers');

    await page.goto(profile);
    await main.getByRole('button', { name: 'Delete customer' }).click();
    const del = page.getByRole('dialog', { name: `Delete ${name}?` });
    await del.getByRole('button', { name: 'Delete' }).click();
    await expect(main.getByRole('table', { name: 'Customers' })).toBeVisible();
    await expect(main).not.toContainText(name);
  } finally {
    for (const id of tables)
      await request.patch(`${API}/tables/${id}`, { headers: owner, data: { isActive: false } });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) =>
      orders.some((o) => o.id === t.orderId),
    ))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
