import { devices, expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { openPage } from './nav';
import { purgeLocations } from './purge';

// HQ > Customers > Quotations: made in HQ, changed, accepted on the customer's phone, and the draft invoice it left is issued.
// The books move once, at the very end. All of it at a location of its own, removed again.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
};

test.use({ actionTimeout: 15_000 });

test('send a quotation, change it, have it accepted on a phone, then issue its invoice', async ({
  page,
  browser,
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
  const venue = `E2E Quotations ${tag}`;
  const name = `Bright Dental ${tag}`;
  const { id: locationId } = await send('post', '/locations', {
    businessId,
    name: venue,
    timezone: 'America/New_York',
  });
  let customerId: string | undefined;
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  try {
    ({ id: customerId } = await send('post', `/businesses/${businessId}/customers`, {
      name,
      isCompany: true,
      consent: true,
    }));

    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    const main = page.getByRole('main');

    await openPage(page, 'Customers', 'Quotations');
    await main.getByRole('link', { name: 'New quotation' }).click();
    await main.getByLabel('Customer', { exact: true }).selectOption({ label: name });
    await main.getByLabel('Venue').selectOption({ label: venue });
    await main.getByLabel('What it is for').fill('Team lunch');
    await main.getByLabel('Note on the quotation').fill('Delivery included.');
    const line = (n: number) => main.getByRole('table').getByRole('row').nth(n);
    const saleTax = async () =>
      (await line(1).getByLabel('Tax').locator('option').allTextContents()).find((o) =>
        o.includes('8.875%'),
      )!;
    await line(1).getByLabel('What').fill('Lunch box');
    await line(1).getByLabel('Quantity').fill('40');
    await line(1).getByLabel('Price').fill('18');
    await line(1)
      .getByLabel('Tax')
      .selectOption({ label: await saleTax() });
    await main.getByRole('button', { name: 'Add a line' }).click();
    await line(2).getByLabel('What').fill('Upstairs room, one day');
    await line(2).getByLabel('Price').fill('250');
    await line(2).getByLabel('Tax').selectOption({ label: 'No tax' });
    await expect(main.getByLabel('Totals')).toContainText('Total$1,033.90');
    await shot(page, 'quotation-new');
    await main.getByRole('button', { name: 'Send…' }).click();
    const sending = page.getByRole('dialog', { name: 'Send this quotation?' });
    await expect(sending).toContainText('E-mail is not set up here');
    await shot(page, 'quotation-send');
    await sending.getByRole('button', { name: /^Send QUO-\d{6}$/ }).click();
    await expect(sending).toBeHidden();
    const heading = page.getByRole('heading', { name: /^QUO-\d{6}$/ });
    await expect(heading).toBeVisible();
    const number = (await heading.textContent())!;
    const quotationUrl = new URL(page.url()).pathname;
    const link = main.getByTestId('quotation-link');
    const first = (await link.textContent())!;
    expect(first).toMatch(/\/q\/[\w-]{43}$/);
    await shot(page, 'quotation-waiting');
    const pdf = await page.request.get(`${quotationUrl}/pdf`);
    expect(pdf.headers()['content-disposition']).toContain(`${number}.pdf`);

    // The customer opens it: never kept by anybody on the way.
    const guest = await phone.newPage();
    const answer = await guest.goto(first);
    expect(answer!.headers()).toMatchObject({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex',
    });
    await expect(guest.getByRole('heading', { name: 'Team lunch' })).toBeVisible();
    await expect(guest.getByTestId('quotation-total')).toHaveText('$1,033.90');
    await expect(guest.getByRole('main')).not.toContainText('4020');
    await shot(guest, 'quotation-guest');

    // Thirty boxes after all: a second version with a link of its own.
    await main.getByRole('link', { name: 'Change' }).click();
    await expect(main.getByLabel('Customer', { exact: true })).toBeDisabled();
    await line(1).getByLabel('Quantity').fill('30');
    await expect(main.getByLabel('Totals')).toContainText('Total$837.92');
    await main.getByRole('button', { name: 'Save change' }).click();
    await expect(main).toContainText('A change is waiting.');
    await shot(page, 'quotation-change');
    await main.getByRole('link', { name: 'Send the change…' }).click();
    const again = page.getByRole('dialog', { name: 'Send the change?' });
    await again.getByRole('button', { name: `Send ${number}` }).click();
    await expect(again).toBeHidden();
    await expect(link).not.toHaveText(first);
    const second = (await link.textContent())!;
    // The page already open still shows the first one: a yes there is refused.
    await guest.getByLabel('Your name').fill('Jamie Reed');
    await guest.getByRole('button', { name: 'Yes, accept' }).click();
    await expect(guest.getByRole('heading', { name: 'There is a newer version' })).toBeVisible();
    await expect(guest.getByRole('button')).toHaveCount(0);
    await shot(guest, 'quotation-replaced');

    await guest.goto(second);
    await expect(guest.getByTestId('quotation-total')).toHaveText('$837.92');
    await guest.getByLabel('Your name').fill('Jamie Reed');
    await guest.getByRole('button', { name: 'No, thank you' }).click();
    // Only asked: nothing is sent by that tap.
    await expect(guest.getByLabel('Why not (optional)')).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Send my no' })).toBeEnabled();
    await guest.getByRole('button', { name: 'Back' }).click();
    await guest.getByRole('button', { name: 'Yes, accept' }).click();
    await expect(guest.getByTestId('quotation-status')).toContainText('Jamie Reed said yes.');
    await expect(guest.getByRole('button')).toHaveCount(0);
    await shot(guest, 'quotation-accepted');

    // Accepted, and nothing is in the books yet.
    await page.reload();
    await expect(main.getByRole('status')).toContainText('A draft invoice was made.');
    await expect(main).toContainText(`${name} has no guest credit account.`);
    await expect(main.getByRole('link', { name: 'Change' })).toHaveCount(0);
    await shot(page, 'quotation-yes');
    const daysFromNow = (n: number) =>
      new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const journal = async () => {
      const res = await request.get(
        `${API}/businesses/${businessId}/journal?from=${daysFromNow(-2)}&to=${daysFromNow(1)}&locationId=${locationId}`,
        { headers },
      );
      expect(res.ok(), await res.text()).toBe(true);
      return (await res.json()).entries.length as number;
    };
    expect(await journal()).toBe(0);
    await send('put', `/customers/${customerId}/credit`, { limitMinor: 200_000, dueDays: 30 });
    await main.getByRole('link', { name: 'Open the draft invoice' }).click();
    await expect(main).toContainText(`Quotation ${number}: Team lunch`);
    await main.getByRole('link', { name: 'Issue…' }).click();
    const issue = page.getByRole('dialog', { name: 'Issue this invoice?' });
    await expect(issue.getByLabel('Posts')).toContainText('$837.92');
    await issue.getByRole('button', { name: /^Issue INV-\d{6}$/ }).click();
    await expect(issue).toBeHidden();
    expect(await journal()).toBe(1);
    await main.getByRole('link', { name: number }).click();
    await expect(main.getByRole('status')).toContainText('It is invoice INV-');

    // Another one, declined by phone.
    await page.goto(`/quotations/new?customer=${customerId}`);
    await main.getByLabel('Venue').selectOption({ label: venue });
    await main.getByLabel('What it is for').fill('Summer party');
    await line(1).getByLabel('What').fill('Buffet');
    await line(1).getByLabel('Price').fill('4150');
    await line(1).getByLabel('Tax').selectOption({ label: 'No tax' });
    await main.getByRole('button', { name: 'Send…' }).click();
    await sending.getByRole('button', { name: /^Send QUO-/ }).click();
    await main.getByRole('button', { name: 'They answered…' }).click();
    const said = page.getByRole('dialog', { name: `What did ${name} say?` });
    await said.getByRole('button', { name: 'No', exact: true }).click();
    await said.getByLabel('Who said it').fill('Jamie Reed');
    await said.getByLabel('Why not (optional)').fill('Too many people for us');
    await said.getByRole('button', { name: 'Save answer' }).click();
    await expect(said).toBeHidden();
    await expect(main.getByRole('status')).toContainText('Jamie Reed said no');
    await main.getByRole('button', { name: 'Withdraw…' }).click();
    const back = page.getByRole('dialog', { name: /^Withdraw QUO-/ });
    await back.getByRole('button', { name: 'Cancel' }).click();

    await openPage(page, 'Customers', 'Quotations');
    const row = main.getByRole('row').filter({ hasText: number });
    await expect(row).toContainText('Version 2');
    await expect(row).toContainText('Accepted');
    await expect(main.getByRole('row').filter({ hasText: 'Summer party' }).first()).toContainText(
      '“Too many people for us”',
    );
    await shot(page, 'quotations');
  } finally {
    await phone.close();
    await purgeLocations([locationId]);
    if (customerId) await request.delete(`${API}/customers/${customerId}`, { headers });
  }
});
