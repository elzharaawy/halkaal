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

test('kitchen display: a sent order goes through the three lanes, is bumped, recalled, and an item is 86ed', async ({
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
  // The start page: this screen has not chosen a station yet.
  await expect(page.getByRole('heading', { name: 'Choose a station' })).toBeVisible();
  await page.getByRole('button', { name: /^All stations: \d+ new/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'All stations' })).toBeVisible();
  const lane = (name: string) => page.getByRole('region', { name, exact: true });
  const ticket = page.getByRole('article', { name: `Ticket ${title}` });
  const inLane = (name: string) => lane(name).getByRole('article', { name: `Ticket ${title}` });
  await expect(inLane('Start cooking')).toBeVisible();
  await expect(ticket).toContainText('2×');
  await expect(ticket).toContainText(bruschetta.name);
  await expect(ticket).toContainText('! Nut allergy');
  await expect(ticket.getByRole('heading', { name: 'Starters' })).toBeVisible();
  await expect(ticket).toContainText('Marco R. · Takeaway');
  await expect(page.getByRole('button', { name: /^All \d+/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // One button per lane: start, finish, bump. Then Recall brings it back, still finished.
  await ticket.getByRole('button', { name: `Start cooking: ${title}` }).click();
  await expect(inLane('Cooking')).toBeVisible();
  await ticket.getByRole('button', { name: `Finish cooking: ${title}` }).click();
  await expect(inLane('Finish')).toBeVisible();
  await expect(ticket.getByLabel(/^Took 0:\d\d$/)).toBeVisible();
  await ticket.getByRole('button', { name: `Bump ticket: ${title}` }).click();
  await expect(ticket).toHaveCount(0);
  await page.getByRole('button', { name: 'Recall last bumped' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Recalled ${title}` })).toBeVisible();
  await expect(inLane('Finish')).toBeVisible();
  // An undo of an item sends it back to the cooks.
  await ticket.getByRole('button', { name: `Undo ready: ${bruschetta.name}` }).click();
  await expect(inLane('Cooking')).toBeVisible();
  await ticket.getByRole('button', { name: `Finish cooking: ${title}` }).click();

  // Below 1024px one lane at a time, with its number on the tab; the two bars stay in view.
  await page.setViewportSize({ width: 768, height: 1024 });
  const tabs = page.getByRole('group', { name: 'Lanes' });
  await expect(ticket).toBeHidden();
  await tabs.getByRole('button', { name: /^Finish: \d+ tickets?$/ }).click();
  await expect(ticket).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recall last bumped' })).toBeInViewport();
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeInViewport();
  for (const [width, height] of [
    [768, 1024],
    [1024, 768],
    [1440, 1048],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    // Everything to tap is 48px to the finger.
    const small = await page.getByRole('button').evaluateAll((all) =>
      all
        .map((b) => [b.getAttribute('aria-label') ?? b.textContent, b.getBoundingClientRect()])
        .filter(([, r]) => (r as DOMRect).width > 0 && (r as DOMRect).height < 48)
        .map(([name]) => name),
    );
    expect(small, `at ${width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await ticket.getByRole('button', { name: `Bump ticket: ${title}` }).click();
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
