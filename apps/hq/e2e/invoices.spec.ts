import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';
import { openPage, switchTo } from './nav';
import { purgeLocations } from './purge';

// HQ > Customers > Invoices: a typed invoice from draft to paid with a credit note on the way, one for a till bill that posts
// nothing, and the settings. All of it at a location of its own, removed again with its entries.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
};

test.use({ actionTimeout: 15_000 });

test('issue a typed invoice, give part of it back, take the payment, then invoice a till bill', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const send = async (method: 'post' | 'put', url: string, data: object) => {
    const res = await request[method](`${API}${url}`, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const { locations } = await (await request.get(`${API}/locations`, { headers })).json();
  const { businessId } = locations[0];
  const tag = Date.now().toString(36);
  const venue = `E2E Invoices ${tag}`;
  const name = `Bright Dental ${tag}`;
  const { id: locationId } = await send('post', '/locations', {
    businessId,
    name: venue,
    timezone: 'America/New_York',
  });
  let customerId: string | undefined;
  try {
    ({ id: customerId } = await send('post', `/businesses/${businessId}/customers`, {
      name,
      isCompany: true,
      email: `bright-${tag}@example.test`,
      billingAddress: '12 Market Street\nBrooklyn, NY 11201',
      consent: true,
    }));
    await send('put', `/customers/${customerId}/credit`, { limitMinor: 200_000, dueDays: 30 });

    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    // The list of invoices opens on this month, by the day of the location HQ is on.
    await switchTo(page, venue);
    const main = page.getByRole('main');

    // The settings: how to pay, and the first number while no invoice is issued yet.
    const settingsUrl = `${API}/businesses/${businessId}/invoice-settings`;
    const before = await (await request.get(settingsUrl, { headers })).json();
    await openPage(page, 'Settings', 'Invoices');
    const first = main.getByLabel('First invoice');
    if (!before.firstNumberFixed) {
      await expect(first).toBeEditable();
      await first.fill('INV-000101');
    }
    await main.getByLabel('How to pay').fill(`By bank to Nonna's Kitchen LLC, ${tag}`);
    await main.getByRole('button', { name: 'Save' }).click();
    await expect(main.getByRole('status')).toHaveText('Saved');
    await expect(main.getByRole('table', { name: 'Changes' })).toContainText(tag);
    await shot(page, 'invoice-settings');

    // A draft with two lines, one taxed: 40 x $18.00 + 8.875%, and a room.
    await openPage(page, 'Customers', 'Invoices');
    await main.getByRole('link', { name: 'New invoice' }).click();
    await main.getByLabel('Customer', { exact: true }).selectOption({ label: name });
    await main.getByLabel('Venue').selectOption({ label: venue });
    await main.getByLabel('Their order number (optional)').fill('PO-2231');
    const line = (n: number) => main.getByRole('table').getByRole('row').nth(n);
    await line(1).getByLabel('What').fill('Lunch box');
    await line(1).getByLabel('Account').selectOption({ label: '4020 Catering and invoices' });
    await line(1).getByLabel('Quantity').fill('40');
    await line(1).getByLabel('Price').fill('18');
    await line(1)
      .getByLabel('Tax')
      .selectOption({ label: await taxOption(page) });
    await main.getByRole('button', { name: 'Add a line' }).click();
    await line(2).getByLabel('What').fill('Upstairs room, one day');
    await line(2).getByLabel('Price').fill('250');
    await line(2).getByLabel('Tax').selectOption({ label: 'No tax' });
    const totals = main.getByLabel('Totals');
    await expect(totals).toContainText('Total$1,033.90');
    await expect(totals).toContainText('Left of the $2,000.00 limit after it$966.10');
    await shot(page, 'invoice-new');

    // Issued: it has its number, and is in the books.
    await main.getByRole('button', { name: 'Issue…' }).click();
    const issue = page.getByRole('dialog', { name: 'Issue this invoice?' });
    await expect(issue.getByLabel('Posts')).toContainText('$1,033.90');
    await expect(issue.getByLabel('Posts')).toContainText('$63.90');
    await shot(page, 'invoice-issue');
    await issue.getByRole('button', { name: /^Issue INV-\d{6}$/ }).click();
    await expect(issue).toBeHidden();
    const heading = page.getByRole('heading', { name: /^INV-\d{6}$/ });
    await expect(heading).toBeVisible();
    const number = (await heading.textContent())!;
    if (!before.firstNumberFixed) expect(number).toBe('INV-000101');
    const invoiceUrl = new URL(page.url()).pathname;
    const pdf = await page.request.get(`${invoiceUrl}/pdf`);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    expect(pdf.headers()['content-disposition']).toContain(`${number}.pdf`);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
    await expect(main.getByRole('link', { name: 'Change' })).toHaveCount(0);

    // Five boxes never came.
    await main.getByRole('button', { name: 'Credit note…' }).click();
    const credit = page.getByRole('dialog', { name: `Credit note for ${number}` });
    const give = credit.getByRole('button', { name: /^Give back/ });
    await credit.getByLabel('Give back: Lunch box').fill('41');
    await expect(credit).toContainText('A quantity up to 40');
    await expect(give).toBeDisabled();
    await credit.getByLabel('Give back: Lunch box').fill('5');
    await credit.getByRole('group', { name: 'Why' }).getByRole('button').first().click();
    await expect(credit).toContainText('Still owes$935.91');
    await shot(page, 'invoice-credit');
    await credit.getByRole('button', { name: 'Give back $97.99' }).click();
    await expect(credit).toBeHidden();
    const history = main.getByRole('table', { name: 'Credit notes and payments' });
    await expect(history.getByRole('row', { name: /CN-\d{6}/ })).toContainText('-$97.99');
    await shot(page, 'invoice');

    // Sent, or a word that this server sends nothing.
    await main.getByRole('button', { name: 'Send by e-mail…' }).click();
    const mail = page.getByRole('dialog', { name: `Send ${number}` });
    await expect(mail).toContainText('E-mail is not set up here');
    await page.keyboard.press('Escape');

    // Paid on the customer's page, like any debt on the account.
    await main.getByRole('link', { name, exact: true }).click();
    await expect(main.getByRole('link', { name: number }).first()).toBeVisible();
    await shot(page, 'invoice-customer');
    await main.getByRole('link', { name: 'Record payment' }).click();
    const pay = page.getByRole('dialog', { name: `Record payment: ${name}` });
    await pay.getByLabel('Amount').fill('935.91');
    await pay.getByLabel('Taken at').selectOption({ label: venue });
    await expect(pay.getByRole('table', { name: 'What this payment pays' })).toContainText(number);
    await pay.getByRole('button', { name: 'Record $935.91' }).click();
    await expect(pay).toBeHidden();
    await page.goto(invoiceUrl);
    await expect(main.getByText('Paid', { exact: true })).toBeVisible();
    await expect(history.getByRole('row', { name: /Paid by bank|Bank/ })).toContainText('-$935.91');

    // The sales report has it on a line of its own: $970.00 less the $90.00 given back.
    await page.goto(`/reports/sales?location=${locationId}&range=today`);
    await expect(main.getByTestId('channel-invoice')).toContainText('$880.00');
    await expect(main).toContainText('1 invoice, 1 credit note');
    await shot(page, 'invoice-sales');

    // A bill put on the account at the till: its invoice posts nothing, and can be withdrawn.
    const items = await e2eMenu(request, API, headers, locationId);
    const order = await send('post', '/orders', { locationId, type: 'takeaway' });
    await send('post', `/orders/${order.id}/lines`, {
      menuItemId: items.tiramisu.id,
      quantity: 2,
      course: 1,
    });
    await send('post', `/orders/${order.id}/send`, {});
    await send('post', `/orders/${order.id}/payments`, {
      method: 'account',
      customerId,
      amountMinor: 2178,
    });
    await page.goto(`/invoices/new?customer=${customerId}&for=bills`);
    await main.getByLabel('Venue').selectOption({ label: venue });
    await main.getByLabel('All bills').check();
    await expect(totals).toContainText('Total$21.78');
    await shot(page, 'invoice-bills');
    await main.getByRole('button', { name: 'Issue…' }).click();
    await expect(issue).toContainText('Posts nothing.');
    await issue.getByRole('button', { name: /^Issue INV-\d{6}$/ }).click();
    await expect(issue).toBeHidden();
    await expect(heading).not.toHaveText(number);
    await expect(main.getByRole('table', { name: 'Bills' })).toContainText(`#${order.orderNumber}`);
    await shot(page, 'invoice-of-bills');
    await main.getByRole('button', { name: 'Withdraw…' }).click();
    const back = page.getByRole('dialog', { name: /^Withdraw INV-/ });
    await back.getByLabel('Why').fill('E2E wrong month');
    await back.getByRole('button', { name: 'Withdraw' }).click();
    await expect(back).toBeHidden();
    await expect(main.getByRole('status')).toContainText('E2E wrong month');

    // The list has both, and the first number is fixed now.
    await page.goto('/invoices');
    const row = main.getByRole('row').filter({ hasText: number });
    await expect(row).toContainText(name);
    await expect(row).toContainText('Credit note $97.99');
    await expect(row).toContainText('Paid');
    await shot(page, 'invoice-list');
    await page.goto('/settings/invoices');
    await expect(first).not.toBeEditable();
    await expect(main).toContainText('Fixed: the first invoice is issued.');
  } finally {
    await purgeLocations([locationId]);
    if (customerId) await request.delete(`${API}/customers/${customerId}`, { headers });
  }
});

/** The demo business's own sales tax, as the form names it. */
async function taxOption(page: Page) {
  const options = await page
    .getByLabel('Tax', { exact: true })
    .first()
    .locator('option')
    .allTextContents();
  return options.find((o) => o.includes('8.875%'))!;
}
