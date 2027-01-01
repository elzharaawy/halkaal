import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';
import { openPage } from './nav';
import { purgeRates } from './purge';

// Settings > Taxes & currency, its second currency: typed and turned on in HQ, on the paper at the till, and the paper keeps its first rate.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
};

test.use({ actionTimeout: 15_000 });

test('a rate typed in HQ is on the printed bill, and the bill keeps it', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const since = new Date();
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const send = async (url: string, data: object, headers = owner) => {
    const res = await request.post(`${API}${url}`, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const { locations } = await (await request.get(`${API}/locations`, { headers: owner })).json();
  const { businessId } = locations.find((l: { id: string }) => l.id === locationId);
  const items = await e2eMenu(request, API, owner, locationId);
  const name = `Rate ${Date.now().toString(36)}`;
  const table = await send(`/locations/${locationId}/tables`, {
    name,
    area: 'E2E room',
    seats: 4,
    posX: 60,
    posY: 60,
  });
  let order = await send('/orders', { locationId, type: 'dine_in', tableId: table.id, covers: 2 });
  order = await send(`/orders/${order.id}/lines`, {
    version: order.version,
    menuItemId: items.lasagne.id,
    course: 1,
  });
  ({ order } = await send(`/orders/${order.id}/send`, { version: order.version }));
  const line = (rate: number) =>
    `about SOS ${(Math.round((order.totalMinor * rate) / 10_000) * 100).toLocaleString('en-US')}`;
  try {
    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    const main = page.getByRole('main').getByRole('region', { name: 'Second currency' });
    await openPage(page, 'Settings', 'Taxes & currency');
    await expect(main.getByRole('button', { name: 'Turn on' })).toBeDisabled();
    const rate = main.getByLabel('Somali shillings (SOS) for $1.00');
    await rate.fill('571.5');
    await expect(main.getByTestId('second-line')).toHaveText('about SOS 33,000 (rate 571.5)');
    await main.getByRole('button', { name: 'Save rate' }).click();
    await expect(main.getByRole('row').filter({ hasText: 'Rate' }).last()).toContainText('571.5');
    await main.getByRole('button', { name: 'Turn on' }).click();
    await expect(main.getByRole('button', { name: 'Turn off' })).toBeVisible();
    await shot(page, 'second-currency');

    // The bill is paid at the till and printed.
    await page.addInitScript(() => {
      window.print = () => document.body.setAttribute('data-printed', 'yes');
    });
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'E2E room' }).click();
    await page.getByRole('button', { name: new RegExp(`^Table ${name}, open order`) }).click();
    await page
      .getByRole('complementary', { name: 'Order' })
      .getByRole('button', { name: /^Pay / })
      .click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await page.getByRole('button', { name: 'Receipt' }).click();
    const paper = page.getByRole('article', { name: 'Receipt' });
    await expect(paper).toContainText(`${line(571.5)} (rate 571.5)`);
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-printed', 'yes');
    await expect(paper).toContainText(`${line(571.5)} (rate 571.5)`);
    await shot(page, 'terminal-second-currency');

    // A slip of the finger is asked about; the right rate is saved. The bill already printed keeps its own.
    await page.goto('/settings#second-currency');
    await rate.fill('5800');
    await main.getByRole('button', { name: 'Save rate' }).click();
    const jump = page.getByRole('dialog', { name: 'Is 5,800 right?' });
    await shot(page, 'second-currency-jump');
    await jump.getByRole('button', { name: 'Change it' }).click();
    await rate.fill('580');
    await main.getByRole('button', { name: 'Save rate' }).click();
    await expect(main.getByRole('row').nth(1)).toContainText('580');
    await expect(main.getByRole('row')).toHaveCount(4);
    const receipt = await (
      await request.get(`${API}/orders/${order.id}/receipt`, { headers: owner })
    ).json();
    expect(receipt.second).toMatchObject({ rateMilli: 571_500, kept: true });
    await main.getByRole('button', { name: 'Turn off' }).click();
    await expect(main.getByRole('button', { name: 'Turn on' })).toBeEnabled();
  } finally {
    await purgeRates(businessId, since);
    await request.patch(`${API}/tables/${table.id}`, { headers: owner, data: { isActive: false } });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((x: { orderId: string }) => x.orderId === order.id))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
