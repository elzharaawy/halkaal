import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';

// HQ: staff credit is turned on and an account opened; the till: a bill on it, only with a manager's PIN; HQ: paid back in
// part, the rest moved to a colleague by two people, the reports, undone, paid, and turned off again.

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
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
};
const signIn = async (page: Page, who: { email: string; password: string }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
};

test('put a meal on a staff account, take part of it back and move the rest to a colleague', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(150_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
  const { businessId } = locations.find((l: { id: string }) => l.id === locationId);
  const items = await e2eMenu(request, API, owner, locationId);
  const post = async (url: string, data: object) => {
    const res = await request.post(`${API}${url}`, { headers: owner, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const tag = Date.now().toString(36);
  const [sam, max] = [`Sam ${tag}`, `Max ${tag}`];
  const partner = {
    displayName: `Pat ${tag}`,
    email: `e2e-pat-${tag}@harbour.test`,
    password: 'member-password-1',
  };
  const hired: string[] = [];
  for (const data of [
    { displayName: sam, roleKey: 'staff', locationId, pin: '7391' },
    { displayName: max, roleKey: 'staff', locationId, pin: '7392' },
    // A second owner: who asks to move a debt cannot agree to it.
    { ...partner, roleKey: 'owner', locationId: null },
  ])
    hired.push((await post('/staff', data)).membershipId);
  const credit = async () =>
    (await request.get(`${API}/businesses/${businessId}/staff-credit`, { headers: owner })).json();
  const before = (await credit()).settings;
  let table = '';
  let orderId = '';
  const partners = await browser.newContext();
  try {
    await signIn(page, OWNER);
    const main = page.getByRole('main');
    await page.goto('/staff/credit');
    await main.getByRole('button', { name: /Turn on…|Settings…/ }).click();
    const settings = page.getByRole('dialog', { name: 'Staff credit settings' });
    await settings.getByLabel(/Staff may put bills on an account/).check();
    await settings.getByLabel('Limit of a new account, in $').fill('50');
    await settings.getByRole('button', { name: 'Save' }).click();
    await expect(settings).toBeHidden();
    for (const name of [sam, max]) {
      await main.getByRole('button', { name: 'Open an account…' }).click();
      const open = page.getByRole('dialog', { name: 'Open an account' });
      await open.getByLabel('Who').selectOption({ label: `${name} · Staff` });
      await expect(open.getByLabel('Limit in $')).toHaveValue('50.00');
      await open.getByRole('button', { name: 'Open the account' }).click();
      await expect(open).toBeHidden();
    }
    await expect(main.getByRole('row').filter({ hasText: sam })).toContainText('Open');
    await expect(main.getByText(/What staff owe equals the/)).toBeVisible();
    await shot(page, 'hq-staff-credit');

    // The till: two tiramisu, $21.78 with tax, on Sam's account. Marco asks; Ana's PIN lets it through.
    table = (
      await post(`/locations/${locationId}/tables`, {
        name: `Sc ${tag}`,
        area: 'E2E room',
        seats: 4,
        posX: 45,
        posY: 45,
      })
    ).id;
    const order = await post('/orders', { locationId, type: 'dine_in', tableId: table, covers: 1 });
    orderId = order.id;
    await post(`/orders/${orderId}/lines`, {
      menuItemId: items.tiramisu.id,
      quantity: 2,
      course: 1,
    });
    await post(`/orders/${orderId}/send`, {});
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'E2E room' }).click();
    await page.getByRole('button', { name: new RegExp(`^Table Sc ${tag}, open order`) }).click();
    await page
      .getByRole('complementary', { name: 'Order' })
      .getByRole('button', { name: /^Pay / })
      .click();
    await page.getByRole('button', { name: /^Guest credit/ }).click();
    const panel = page.getByLabel('Guest credit', { exact: true });
    await panel.getByLabel('Search customers').fill(sam);
    const found = panel.getByRole('radio', { name: new RegExp(sam) });
    // What a colleague owes is not Marco's business.
    await expect(found).toContainText('Staff account');
    await expect(panel).not.toContainText('owes');
    await found.click();
    await expect(panel).toContainText('A manager approves every bill on a staff account.');
    await shot(page, 'terminal-staff-credit');
    await panel.getByRole('button', { name: `Put $21.78 on Sam's account` }).click();
    const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
    await expect(approve).toContainText(`${sam} cannot approve their own.`);
    await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
    await page.keyboard.type('4321');
    await shot(page, 'terminal-staff-credit-approval');
    await approve.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText(`$21.78 put on ${sam}'s account`)).toBeVisible();

    // HQ: $10.00 paid back by bank.
    await page.goto('/staff/credit');
    await main.getByRole('link', { name: sam }).click();
    await expect(main.getByRole('region', { name: 'Bills' })).toContainText(
      'Approved by Ana Costa',
    );
    const profile = page.url();
    await main.getByRole('link', { name: 'Record a repayment' }).click();
    const pay = page.getByRole('dialog', { name: `Record a repayment: ${sam}` });
    // No pay run took anything off Sam's pay.
    await expect(pay.getByRole('option', { name: 'From wages' })).toBeDisabled();
    await pay.getByLabel('Amount').fill('10');
    await expect(pay).toContainText('Still owed after this$11.78');
    await shot(page, 'hq-staff-repayment');
    await pay.getByRole('button', { name: 'Record $10.00' }).click();
    await expect(pay).toBeHidden();
    const history = main.getByRole('region', { name: 'Repayments, transfers and write-offs' });
    await expect(history).toContainText('−$10.00');

    // $5.00 of the rest is Max's: the second owner asks, and cannot agree.
    const theirs = await partners.newPage();
    await signIn(theirs, partner);
    await theirs.goto(profile);
    await theirs.getByRole('button', { name: 'Move debt…' }).click();
    const move = theirs.getByRole('dialog', { name: 'Ask to move a debt' });
    await move.getByLabel('To').selectOption({ label: `${max} · owes $0.00 of $50.00` });
    await move.getByLabel('Amount').fill('5');
    await move.getByLabel('Why').fill('E2E ate half of it');
    await expect(move).toContainText(`${sam} will owe$6.78`);
    await expect(move).toContainText(`${max} will owe$5.00`);
    await expect(move).toContainText('Owed by both, as now$11.78');
    await shot(theirs, 'hq-transfer-ask');
    await move.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(move).toBeHidden();
    await expect(theirs.getByRole('status', { name: 'Transfer waiting' })).toContainText(
      `You asked to move $5.00 from ${sam} to ${max}`,
    );
    await theirs.goto('/reports/credit-transfers');
    const waits = (on: Page) =>
      on
        .getByRole('region', { name: 'Waiting for a second person' })
        .getByRole('row')
        .filter({ hasText: sam });
    await expect(waits(theirs)).toContainText('You asked: somebody else agrees');

    await page.goto('/reports/credit-transfers');
    await expect(waits(page)).toContainText(partner.displayName);
    await shot(page, 'hq-credit-transfers-waiting');
    await waits(page).getByRole('button', { name: 'Agree…' }).click();
    const agree = page.getByRole('dialog', { name: `Move $5.00 from ${sam} to ${max}?` });
    await expect(agree).toContainText('Owed by both, as now$11.78');
    await shot(page, 'hq-transfer-agree');
    await agree.getByRole('button', { name: 'Move $5.00' }).click();
    await expect(agree).toBeHidden();
    const moved = main.getByRole('region', { name: 'Moved' }).getByRole('row').filter({
      hasText: sam,
    });
    await expect(moved).toHaveCount(1);
    await expect(moved).toContainText('E2E ate half of it');
    await expect(main.getByText(/never how much is owed/)).toBeVisible();
    await shot(page, 'hq-credit-transfers');

    // The report: who owes what, equal to 1060.
    await page.goto('/reports/staff-credit');
    const inReport = main.getByRole('row').filter({ hasText: sam });
    for (const amount of ['$21.78', '−$10.00', '−$5.00', '$6.78'])
      await expect(inReport).toContainText(amount);
    await expect(main.getByText(/Opening and closing equal 1060/)).toBeVisible();
    await shot(page, 'hq-staff-credit-report');

    // Moved back, with the opposite entry.
    await page.goto(profile);
    await expect(history).toContainText(`Moved to ${max}`);
    await shot(page, 'hq-staff-account');
    await history.getByRole('button', { name: 'Undo the transfer of $5.00' }).click();
    const undo = page.getByRole('dialog', { name: 'Undo the transfer of $5.00' });
    await undo.getByLabel('Reason').fill('E2E Sam had both');
    await undo.getByRole('button', { name: 'Undo' }).click();
    await expect(undo).toBeHidden();
    await expect(history).toContainText('E2E Sam had both');
    await main.getByRole('link', { name: 'Record a repayment' }).click();
    await pay.getByLabel('Amount').fill('11.78');
    await pay.getByRole('button', { name: 'Record $11.78' }).click();
    await expect(pay).toBeHidden();
    await expect(main.getByRole('link', { name: 'Record a repayment' })).toHaveCount(0);

    // Staff are no customers.
    await page.goto('/customers');
    await expect(main.getByRole('table', { name: 'Customers' })).toBeVisible();
    await expect(main).not.toContainText(sam);
  } finally {
    await partners.close();
    await request.put(`${API}/businesses/${businessId}/staff-credit/settings`, {
      headers: owner,
      data: before,
    });
    for (const id of hired)
      await request.patch(`${API}/staff/${id}`, { headers: owner, data: { isActive: false } });
    if (table)
      await request.patch(`${API}/tables/${table}`, { headers: owner, data: { isActive: false } });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === orderId))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
