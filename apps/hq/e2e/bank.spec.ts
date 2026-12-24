import { expect, test, type APIRequestContext } from '@playwright/test';
import { e2eMenu } from './menu';
import { purgeLocations } from './purge';
import { openPage } from './nav';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const usd = (minor: number) =>
  (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** A location of the test's own with one card sale (and a tip) and one cash sale in a drawer that is closed. */
async function tradedLocation(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (method: 'get' | 'post', path: string, data?: object) => {
    const r = await request[method](`${API}${path}`, { headers, ...(data ? { data } : {}) });
    expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const { locations } = await call('get', '/locations');
  const name = `E2E Bank ${Date.now().toString(36)}`;
  const { id } = await call('post', '/locations', {
    businessId: locations[0].businessId,
    name,
    timezone: 'America/New_York',
  });
  const items = await e2eMenu(request, API, headers, id);
  const sell = async (method: 'cash' | 'card', tipMinor: number) => {
    let order = await call('post', '/orders', { locationId: id, type: 'takeaway', covers: 1 });
    order = await call('post', `/orders/${order.id}/lines`, {
      menuItemId: items.lasagne.id,
      course: 1,
    });
    order = (await call('post', `/orders/${order.id}/send`, { version: order.version })).order;
    await call('post', `/orders/${order.id}/payments`, {
      method,
      amountMinor: order.totalMinor,
      tipMinor,
      ...(method === 'cash' ? { tenderedMinor: order.totalMinor + tipMinor } : {}),
    });
    return order.totalMinor as number;
  };
  try {
    const shift = await call('post', `/locations/${id}/shifts`, { openingFloatMinor: 10_000 });
    const total = await sell('card', 500);
    await sell('cash', 0);
    await call('post', `/shifts/${shift.id}/count`, { count: { '1': 10_000 + total } });
    await call('post', `/shifts/${shift.id}/close`, {});
    return { id, name, total };
  } catch (error) {
    await purgeLocations([id]);
    throw error;
  }
}

// Phase 5 slice 7: a card payout, a cash deposit, ticking them on the bank statement, tips paid by transfer, and the
// sales tax report. Everything happens at the test's own location, which is removed again with its books.
test('finance: card payout, deposit, bank match, tips and sales tax', async ({ page, request }) => {
  const place = await tradedLocation(request);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await openPage(page, 'Finance', 'Chart of accounts', 'Books');
    await page.getByRole('main').getByRole('link', { name: 'Bank, tax & tips' }).click();
    await expect(page.getByRole('heading', { name: 'Bank & payouts' })).toBeVisible();

    // The card payout: the open days and what they hold are filled in; fees of $1.00.
    await page.getByRole('button', { name: 'Record card payout' }).click();
    const payout = page.getByRole('dialog', { name: 'Record card payout' });
    await payout.getByLabel('Location').selectOption({ label: place.name });
    const card = place.total + 500;
    await expect(payout.getByLabel('Card sales paid out')).toHaveValue((card / 100).toFixed(2));
    await expect(payout.getByText(`Card clearing holds ${usd(card)} for those days`)).toBeVisible();
    await payout.getByLabel('Processor fees').fill('1.00');
    await payout.getByLabel('Reference (optional)').fill('E2E-PO');
    await expect(
      payout.getByText(`Posts: Bank +${usd(card - 100)} · Card fees +$1.00`),
    ).toBeVisible();
    await payout.getByRole('button', { name: 'Record payout' }).click();
    await expect(payout).toBeHidden();
    const payouts = page.getByRole('table', { name: 'Card payouts' });
    const row = payouts.getByRole('row').filter({ hasText: place.name });
    await expect(row).toContainText(usd(card - 100));

    // The cash deposit of the closed drawer; more than is waiting is refused.
    await page.getByRole('button', { name: 'Record cash deposit' }).click();
    const deposit = page.getByRole('dialog', { name: 'Record cash deposit' });
    await deposit.getByLabel('Location').selectOption({ label: place.name });
    await expect(deposit.getByRole('checkbox')).toHaveCount(1);
    await expect(deposit.getByLabel('Amount deposited')).toHaveValue(
      (place.total / 100).toFixed(2),
    );
    await deposit.getByLabel('Amount deposited').fill('9999.00');
    await deposit.getByRole('button', { name: 'Record deposit' }).click();
    await expect(deposit.getByRole('alert')).toContainText('more than the cash waiting');
    await deposit.getByLabel('Amount deposited').fill((place.total / 100).toFixed(2));
    await deposit.getByRole('button', { name: 'Record deposit' }).click();
    await expect(deposit).toBeHidden();
    const deposits = page.getByRole('table', { name: 'Cash deposits' });
    await expect(deposits.getByRole('row').filter({ hasText: place.name })).toContainText(
      usd(place.total),
    );

    // Undo needs a reason and keeps the record, struck out.
    await row.getByRole('button', { name: 'Undo card payout' }).click();
    const undo = page.getByRole('dialog', { name: 'Undo card payout' });
    await undo.getByLabel('Reason').fill('Typed for a test');
    await undo.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(undo).toBeHidden();
    await expect(row).toContainText('Undone by Olivia Harbour: Typed for a test');

    // The bank statement: the lines tick up to the balance typed. Nothing is saved.
    await page.getByRole('main').getByRole('link', { name: 'Match statement' }).click();
    await expect(page.getByRole('heading', { name: 'Match statement' })).toBeVisible();
    await page.getByLabel('Closing balance').fill('123456.78');
    await expect(page.getByRole('status')).toContainText('still missing');
    await expect(page.getByRole('button', { name: 'Save matched statement' })).toBeDisabled();
    await page
      .getByLabel(`Cash deposit, ${usd(place.total)}`)
      .last()
      .check();

    // Tips: the owner took the card payment, so the tip is owed to them. The drawer is closed: pay by transfer.
    await page.getByRole('main').getByRole('link', { name: 'Tips', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tips' })).toBeVisible();
    await page.locator('#tips-location').selectOption({ label: place.name });
    const people = page.getByRole('table', { name: 'Tips per person' });
    await expect(people.getByRole('row').filter({ hasText: 'Olivia Harbour' })).toContainText(
      '$5.00',
    );
    await page.getByRole('button', { name: 'Pay out tips' }).click();
    const tips = page.getByRole('dialog', { name: 'Pay out tips' });
    await expect(tips.getByText('The drawer is closed: open it to pay in cash.')).toBeVisible();
    await tips.getByRole('button', { name: 'Record $5.00' }).click();
    await expect(tips).toBeHidden();
    await expect(
      page.getByRole('table', { name: 'Tip payouts' }).getByRole('row').nth(1),
    ).toContainText('Bank');
    await expect(page.getByRole('button', { name: 'Pay out tips' })).toBeDisabled();

    // Sales tax of this month: per rate and location, agreeing with the books.
    await page.getByRole('main').getByRole('link', { name: 'Sales tax', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sales tax' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Month' }).selectOption({ index: 0 });
    const rates = page.getByRole('table', { name: 'Tax per rate' });
    await expect(rates.getByRole('row').filter({ hasText: place.name })).toBeVisible();
    await expect(page.getByText('Agrees with the books')).toBeVisible();
    const month = new URL(page.url()).searchParams.get('month');
    const csv = await page.request.get(`/finance/export/sales-tax?month=${month}`);
    expect(await csv.text()).toContain('Rate,Location,Taxable sales');
  } finally {
    await purgeLocations([place.id]);
  }
});
