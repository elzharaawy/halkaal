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

/** A word of its own for each run, letters only: the search would take three digits in it for part of a phone number. */
const newTag = () =>
  Array.from(Date.now().toString(26), (c) => String.fromCharCode(97 + parseInt(c, 26))).join('');

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

test('put bills on a customer account, take a payment, write off the rest and delete the customer', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  const tag = newTag();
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
  // A manager of this venue only: may ask for a write-off, not agree to one.
  const kim = {
    displayName: `Kim ${tag}`,
    email: `e2e-kim-${tag}@harbour.test`,
    password: 'member-password-1',
  };
  const hired = await request.post(`${API}/staff`, {
    headers: owner,
    data: { ...kim, roleKey: 'manager', locationId },
  });
  expect(hired.status(), await hired.text()).toBe(201);
  const { membershipId: kimId } = await hired.json();
  const managers = await browser.newContext();
  try {
    await sentOrder(2);
    await sentOrder(1);

    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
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
      await page.getByRole('group', { name: 'Enter your PIN' }).focus();
      await page.keyboard.type('1234');
      await page.keyboard.press('Enter');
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

    // The ledger, and the statement behind the name: two bills, the payment, $7.67 left; then print it.
    await page.goto('/reports/customer-ledger');
    await expect(main.getByText(/Opening and closing equal 1050/)).toBeVisible();
    const inLedger = main.getByRole('row').filter({ hasText: name });
    await expect(inLedger).toContainText('$32.67');
    await expect(inLedger).toContainText('−$25.00');
    await expect(inLedger).toContainText('$7.67');
    await shot(page, 'hq-customer-ledger');
    await inLedger.getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { name: `Statement: ${name}` })).toBeVisible();
    const moves = main.getByRole('region', { name: 'Movements' });
    await expect(moves.getByRole('row', { name: /Paid by bank/ })).toContainText('$7.67');
    await expect(
      moves.getByRole('link', { name: `Bill #${orders[0]!.orderNumber}` }),
    ).toBeVisible();
    await shot(page, 'hq-customer-statement');
    const printed = await page.request.get(
      (await main.getByRole('link', { name: 'Print', exact: true }).getAttribute('href'))!,
    );
    expect(printed.headers()['content-type']).toContain('application/pdf');
    // Last month there was nothing.
    await main.getByRole('link', { name: 'Last month' }).click();
    await expect(moves.getByRole('row', { name: /Paid by bank/ })).toHaveCount(0);
    await main.getByRole('link', { name: 'Open customer' }).click();
    await expect(page).toHaveURL(profile);

    // The venue's manager asks to write off the rest: they still owe it until somebody else agrees.
    const theirs = await managers.newPage();
    await theirs.goto('/login');
    await theirs.getByLabel('Email').fill(kim.email);
    await theirs.getByLabel('Password').fill(kim.password);
    await theirs.getByRole('button', { name: 'Sign in' }).click();
    await expect(theirs.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await theirs.goto(profile);
    await theirs.getByRole('button', { name: 'Write off…' }).click();
    const off = theirs.getByRole('dialog', { name: 'Ask to write off a debt' });
    await expect(off.getByLabel('Amount')).toHaveValue('7.67');
    await off.getByLabel('Why').fill('E2E moved away');
    await shot(theirs, 'hq-write-off-ask');
    await off.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(off).toBeHidden();
    await expect(theirs.getByRole('status', { name: 'Write-off waiting' })).toContainText(
      'You asked to write off $7.67',
    );
    await expect(theirs.getByRole('button', { name: 'Write off…' })).toHaveCount(0);
    await shot(theirs, 'hq-write-off-waiting');

    // The owner agrees in the register, which names both and still equals 6600.
    await page.goto('/reports/write-offs');
    const asked = main
      .getByRole('region', { name: 'Waiting for a second person' })
      .getByRole('row')
      .filter({ hasText: name });
    await expect(asked).toContainText(kim.displayName);
    await expect(asked).toContainText('Owes $7.67');
    await shot(page, 'hq-write-offs-waiting');
    await asked.getByRole('button', { name: 'Agree…' }).click();
    const agree = page.getByRole('dialog', { name: `Write off $7.67 for ${name}?` });
    await expect(agree).toContainText('Still owes$0.00');
    await shot(page, 'hq-write-off-agree');
    await agree.getByRole('button', { name: 'Write off $7.67' }).click();
    await expect(agree).toBeHidden();
    const gone = main
      .getByRole('region', { name: 'Written off' })
      .getByRole('row')
      .filter({ hasText: name });
    await expect(gone).toHaveCount(1);
    await expect(gone).toContainText('E2E moved away');
    await expect(gone).toContainText(kim.displayName);
    await expect(gone).not.toContainText('Own approval');
    await expect(gone).toContainText('$7.67');
    await expect(asked).toHaveCount(0);
    await expect(main.getByText(/in this register and .* typed by hand equal the/)).toBeVisible();
    await shot(page, 'hq-write-offs');
    await page.goto('/customers');
    await shot(page, 'hq-customers');

    await page.goto(profile);
    await main.getByRole('button', { name: 'Delete customer' }).click();
    const del = page.getByRole('dialog', { name: `Delete ${name}?` });
    await del.getByRole('button', { name: 'Delete' }).click();
    await expect(main.getByRole('table', { name: 'Customers' })).toBeVisible();
    await expect(main).not.toContainText(name);
  } finally {
    await managers.close();
    await request.patch(`${API}/staff/${kimId}`, { headers: owner, data: { isActive: false } });
    for (const id of tables)
      await request.patch(`${API}/tables/${id}`, { headers: owner, data: { isActive: false } });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) =>
      orders.some((o) => o.id === t.orderId),
    ))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});

test('add a customer at the till, refund a bill paid two ways and take a debt in cash', async ({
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
  const open = await (
    await request.get(`${API}/locations/${locationId}/shift`, { headers: owner })
  ).json();
  if (!open.shift)
    await request.post(`${API}/locations/${locationId}/shifts`, {
      headers: owner,
      data: { openingFloatMinor: 15_000 },
    });
  const tag = newTag();
  const name = `Noor ${tag}`;
  const phone = `(917) 555-${String(Date.now()).slice(-4)}`;
  const post = async (url: string, data: object) =>
    (await request.post(`${API}${url}`, { headers: owner, data })).json();
  const table = await post(`/locations/${locationId}/tables`, {
    name: `New ${tag}`,
    area: 'E2E room',
    seats: 4,
    posX: 80,
    posY: 80,
  });
  const order = await post('/orders', {
    locationId,
    type: 'dine_in',
    tableId: table.id,
    covers: 2,
  });
  try {
    // Two tiramisu: $21.78 with tax.
    await post(`/orders/${order.id}/lines`, {
      menuItemId: items.tiramisu.id,
      quantity: 2,
      course: 1,
    });
    await post(`/orders/${order.id}/send`, {});

    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'E2E room' }).click();
    await page.getByRole('button', { name: new RegExp(`^Table New ${tag}, open order`) }).click();
    const aside = page.getByRole('complementary', { name: 'Order' });
    const add = async (typed: string) => {
      await aside.getByRole('button', { name: /^Customer|^Noor/ }).click();
      await page.getByRole('button', { name: 'New customer' }).click();
      const dialog = page.getByRole('dialog', { name: 'New customer' });
      await dialog.getByLabel('Name', { exact: true }).fill(typed);
      await dialog.getByLabel('Phone', { exact: true }).fill(phone);
      // Not without their word.
      await expect(dialog.getByRole('button', { name: 'Add customer' })).toBeDisabled();
      await dialog.getByLabel(/They agreed that we keep/).check();
      return dialog;
    };
    const dialog = await add(name);
    await shot(page, 'terminal-new-customer');
    await dialog.getByRole('button', { name: 'Add customer' }).click();
    await expect(dialog).toBeHidden();
    await expect(aside).toContainText(name);

    // In HQ with the number, and no account until HQ opens one.
    const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
    const { businessId } = locations.find((l: { id: string }) => l.id === locationId);
    const list = await (
      await request.get(`${API}/businesses/${businessId}/customers?q=${tag}`, { headers: owner })
    ).json();
    expect(list.rows).toMatchObject([{ name, phone, credit: null }]);
    const id = list.rows[0].id as string;
    await request.put(`${API}/customers/${id}/credit`, {
      headers: owner,
      data: { limitMinor: 10_000, dueDays: 30 },
    });

    // $5.00 in cash, the rest on the account; then one tiramisu ($10.89) back: $5.00 cash, $5.89 off the account.
    await post(`/orders/${order.id}/payments`, {
      method: 'cash',
      amountMinor: 500,
      tenderedMinor: 500,
    });
    const paid = await post(`/orders/${order.id}/payments`, {
      method: 'account',
      customerId: id,
      amountMinor: 1_678,
    });
    expect(paid.order.status).toBe('paid');
    await page.getByRole('button', { name: 'Floor' }).click();
    await page.getByRole('button', { name: 'Closed bills' }).click();
    await page.getByRole('button', { name: `Table New ${tag}, $21.78` }).click();
    await page
      .getByRole('group', { name: 'Refund E2E Tiramisu' })
      .getByRole('button', { name: 'More' })
      .click();
    await expect(page.getByText('$5.00 back in cash, $5.89 off')).toBeVisible();
    await shot(page, 'terminal-refund-split');
    await page.getByRole('button', { name: 'Refund $10.89' }).click();
    const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
    await approve.getByRole('radio', { name: 'Customer complaint' }).click();
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await approve.getByRole('button', { name: 'Approve refund' }).click();
    const done = page.getByRole('main').getByRole('status');
    await expect(done).toContainText('Give $5.00 back from the drawer.');
    await expect(done).toContainText(`${name} owes $5.89 less.`);
    await shot(page, 'terminal-refund-split-done');
    await page.getByRole('button', { name: 'Done' }).click();

    // $10.89 is still owed: $4.00 of it in cash at the drawer.
    await page.getByRole('button', { name: 'Closed bills' }).click();
    await page.getByRole('button', { name: 'Cash drawer' }).click();
    await page.getByRole('button', { name: 'Guest pays what they owe' }).click();
    const debt = page.getByRole('dialog', { name: 'Guest pays what they owe' });
    await debt.getByLabel('Search customers').fill(tag);
    await debt.getByRole('radio', { name: new RegExp(name) }).click();
    await debt.getByRole('button', { name: 'Next' }).click();
    await expect(debt).toContainText('Owes $10.89');
    await debt
      .getByRole('group', { name: 'Cash taken keypad' })
      .getByRole('button', { name: '4' })
      .click();
    await shot(page, 'terminal-debt-cash');
    await debt.getByRole('button', { name: 'Take $4.00' }).click();
    await expect(page.getByRole('main').getByRole('status')).toContainText(
      `$4.00 taken from ${name}`,
    );
    await expect(page.getByRole('region', { name: 'Drawer' })).toContainText(
      'Paid in (Guest credit paid)$4.00',
    );
    await shot(page, 'terminal-drawer-debt');
    const owes = await (await request.get(`${API}/customers/${id}`, { headers: owner })).json();
    expect(owes.credit.owedMinor).toBe(689);
  } finally {
    await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});

test('merge two copies of a customer and pay their credit back', async ({ page, request }) => {
  test.setTimeout(90_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  const send = async (method: 'post' | 'put', url: string, data: object) => {
    const res = await request[method](`${API}${url}`, { headers: owner, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
  const { businessId } = locations.find((l: { id: string }) => l.id === locationId);
  const tag = newTag();
  const [name, copyName] = [`Robin Vale ${tag}`, `Robin V ${tag}`];
  const add = async (who: object) => {
    const { id } = await send('post', `/businesses/${businessId}/customers`, {
      ...who,
      consent: true,
    });
    await send('put', `/customers/${id}/credit`, { limitMinor: 10_000, dueDays: 30 });
    return id as string;
  };
  const digits = String(Date.now()).slice(-4);
  const kept = await add({ name, phone: `(646) 555-${digits}` });
  const copy = await add({ name: copyName, email: `robin-${tag}@example.com` });
  // Two tiramisu ($21.78) on the copy's account, paid by bank, then one given back: $10.89 in credit.
  const order = await send('post', '/orders', { locationId, type: 'takeaway', covers: 1 });
  await send('post', `/orders/${order.id}/lines`, {
    menuItemId: items.tiramisu.id,
    quantity: 2,
    course: 1,
  });
  const sent = await send('post', `/orders/${order.id}/send`, {});
  try {
    await send('post', `/orders/${order.id}/payments`, {
      method: 'account',
      customerId: copy,
      amountMinor: 2_178,
    });
    const { today } = await (
      await request.get(`${API}/customers/${copy}`, { headers: owner })
    ).json();
    const money = { method: 'bank', paidOn: today, locationId };
    await send('post', `/customers/${copy}/credit/payments`, {
      ...money,
      id: crypto.randomUUID(),
      amountMinor: 2_178,
    });
    await send('post', `/orders/${order.id}/refunds`, {
      method: 'account',
      reason: 'E2E',
      lines: [{ lineId: sent.order.lines[0].id, quantity: 1 }],
    });

    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    const main = page.getByRole('main');
    await page.goto(`/customers/${kept}`);
    await main.getByRole('link', { name: 'Merge a copy' }).click();
    await main.getByLabel('Search customers').fill(tag);
    await main.getByRole('button', { name: 'Search' }).click();
    await shot(page, 'hq-merge-choose');
    await main.getByRole('link', { name: `Choose ${copyName}` }).click();
    const table = main.getByRole('table', { name: 'What the merge does' });
    const owes = table.getByRole('row', { name: /^Owes/ });
    await expect(owes.getByRole('cell')).toHaveText([
      'Owes',
      '$0.00',
      '$10.89 in credit',
      '$10.89 in credit',
    ]);
    await expect(
      table
        .getByRole('row', { name: /^E-mail/ })
        .getByRole('cell')
        .last(),
    ).toHaveText(`robin-${tag}@example.com`);
    await expect(main).toContainText(`Not kept from the other copy: Name ${copyName}`);
    await shot(page, 'hq-merge-preview');
    await main.getByRole('button', { name: `Merge into ${name}` }).click();
    await expect(page).toHaveURL(new RegExp(`/customers/${kept}$`));
    await expect(main).toContainText(`${copyName}, `);
    await expect(main.getByRole('row').filter({ hasText: `#${order.orderNumber}` })).toBeVisible();
    // The old address leads here.
    await page.goto(`/customers/${copy}`);
    await expect(page).toHaveURL(new RegExp(`/customers/${kept}$`));

    await main.getByRole('button', { name: 'Pay back credit' }).click();
    const dialog = page.getByRole('dialog', { name: `Pay ${name} back` });
    await expect(dialog.getByLabel('Amount')).toHaveValue('10.89');
    await dialog.getByLabel('Amount').fill('10.90');
    await dialog.getByRole('button', { name: 'Record pay back' }).click();
    await expect(dialog).toContainText(`${name} has $10.89 in credit, not more`);
    await dialog.getByLabel('Amount').fill('10.89');
    await shot(page, 'hq-pay-back');
    await dialog.getByRole('button', { name: 'Record pay back' }).click();
    await expect(dialog).toBeHidden();
    await main.getByRole('link', { name: 'Guest credit', exact: true }).click();
    await expect(
      main.getByRole('row').filter({ hasText: 'Paid back: bank transfer' }),
    ).toContainText('$10.89');
    await shot(page, 'hq-paid-back');
    await expect(main.getByRole('button', { name: 'Pay back credit' })).toBeHidden();
  } finally {
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
