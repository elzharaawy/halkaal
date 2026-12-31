import { expect, test, type APIRequestContext } from '@playwright/test';
import { e2eMenu } from './menu';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
// The KDS dev server signs in as the seeded kitchen display (dev-kds-token).
const KDS = `http://localhost:${process.env.E2E_KDS_PORT ?? 5176}/kds/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

interface MenuItem {
  id: string;
  name: string;
}

/** Signs Marco in on the seeded terminal, the way the POS does. */
async function staffSession(request: APIRequestContext) {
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
  const locationId: string = me.locationId;
  const menuItems = async (): Promise<MenuItem[]> => {
    const menu = await (
      await request.get(`${API}/locations/${locationId}/menu`, { headers })
    ).json();
    return menu.categories.flatMap((c: { items: MenuItem[] }) => c.items);
  };
  return { headers, locationId, menuItems };
}

test('kitchen display: a sent order shows up, is bumped, recalled, and an item is 86ed', async ({
  page,
  request,
}) => {
  const { headers, locationId, menuItems } = await staffSession(request);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const { bruschetta } = await e2eMenu(
    request,
    API,
    { authorization: `Bearer ${login.accessToken}` },
    locationId,
  );

  // A takeaway with an allergy note, sent to the kitchen from the "terminal".
  let order = await (
    await request.post(`${API}/orders`, {
      headers,
      data: { locationId, type: 'takeaway', covers: 1 },
    })
  ).json();
  order = await (
    await request.post(`${API}/orders/${order.id}/lines`, {
      headers,
      data: {
        version: order.version,
        menuItemId: bruschetta.id,
        quantity: 2,
        modifierOptionIds: [],
        seat: null,
        course: 1,
        note: 'Nut allergy',
      },
    })
  ).json();
  await request.post(`${API}/orders/${order.id}/send`, {
    headers,
    data: { version: order.version },
  });
  const title = `Takeaway #${order.orderNumber}`;

  await page.goto(KDS);
  await expect(page.getByRole('heading', { name: 'Kitchen', exact: true })).toBeVisible();
  // The start page: this screen has not chosen a station yet.
  await page.getByRole('button', { name: /^All stations: \d+ new/ }).click();
  const ticket = page.getByRole('article', { name: `Ticket ${title}` });
  await expect(ticket).toBeVisible();
  await expect(ticket).toContainText('2×');
  await expect(ticket).toContainText(bruschetta.name);
  await expect(ticket).toContainText('! Nut allergy');
  await expect(ticket.getByRole('heading', { name: 'Starters' })).toBeVisible();
  await expect(ticket).toContainText('Marco R. · Takeaway');
  await expect(page.getByRole('button', { name: /^All \d+/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Bump it off, then bring it back with Recall.
  await page.getByRole('button', { name: `Bump ${title}` }).click();
  await expect(ticket).toHaveCount(0);
  await page.getByRole('button', { name: 'Recall last bumped' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Recalled ${title}` })).toBeVisible();
  await expect(ticket).toBeVisible();
  await page.getByRole('button', { name: `Bump ${title}` }).click();
  await expect(ticket).toHaveCount(0);

  // The screen keeps its kitchen after a reload.
  const station = page.getByRole('navigation', { name: 'Stations' }).getByRole('button').nth(1);
  await station.click();
  await expect(station).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(station).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^All \d+/ }).click();

  // 86 an item: the POS menu stops offering it; un-86 brings it back.
  await page.getByRole('button', { name: '86 an item' }).click();
  const dialog = page.getByRole('dialog', { name: '86 an item' });
  const tile = dialog.getByRole('button', { name: new RegExp(`^${bruschetta.name}`) });
  await expect(tile).toHaveAttribute('aria-pressed', 'false');
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  expect((await menuItems()).some((i) => i.id === bruschetta.id)).toBe(false);
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'false');
  expect((await menuItems()).some((i) => i.id === bruschetta.id)).toBe(true);
});
