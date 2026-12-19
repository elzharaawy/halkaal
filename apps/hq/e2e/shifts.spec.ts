import { expect, test, type APIRequestContext } from '@playwright/test';

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = 'http://localhost:5175/terminal/';
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const money = (minor: number) =>
  `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function session(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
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
  return {
    owner,
    staff: { authorization: `Bearer ${token.accessToken}` },
    locationId: me.locationId as string,
  };
}

/**
 * Close whatever drawer earlier tests left open, counting exactly what is expected. Blind count: the
 * shift hides the expected cash, so read it from the owner's X report (managers may run one).
 */
async function closeOpenDrawer(
  request: APIRequestContext,
  owner: Record<string, string>,
  locationId: string,
) {
  const { shift } = await (
    await request.get(`${API}/locations/${locationId}/shift`, { headers: owner })
  ).json();
  if (!shift) return;
  const x = await (
    await request.get(`${API}/shifts/${shift.id}/report`, { headers: owner })
  ).json();
  await request.post(`${API}/shifts/${shift.id}/count`, {
    headers: owner,
    data: { count: { '1': x.shift.expectedMinor } },
  });
  await request.post(`${API}/shifts/${shift.id}/close`, { headers: owner, data: {} });
}

test('open the drawer, pay out with a manager, close with a blind count and a Z report', async ({
  page,
  request,
}) => {
  const { owner, staff, locationId } = await session(request);
  await closeOpenDrawer(request, owner, locationId);

  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your 4-digit PIN' }).focus();
  await page.keyboard.type('1234');

  // Open Drawer 1 with a $150 float.
  await page.getByRole('button', { name: 'Cash drawer' }).click();
  await expect(page.getByRole('heading', { name: 'Open the cash drawer' })).toBeVisible();
  await page.getByRole('button', { name: '$150', exact: true }).click();
  await page.getByRole('button', { name: 'Open drawer' }).click();
  await expect(page.getByRole('region', { name: 'Drawer' })).toContainText('Opening float$150.00');

  // A takeaway paid in cash ($20 handed over) while the drawer is open.
  const menu = await (
    await request.get(`${API}/locations/${locationId}/menu`, { headers: staff })
  ).json();
  const tiramisu = menu.categories
    .flatMap((c: { items: { id: string; name: string }[] }) => c.items)
    .find((i: { name: string }) => i.name === 'Tiramisu');
  let order = await (
    await request.post(`${API}/orders`, {
      headers: staff,
      data: { locationId, type: 'takeaway', covers: 1 },
    })
  ).json();
  order = await (
    await request.post(`${API}/orders/${order.id}/lines`, {
      headers: staff,
      data: { version: order.version, menuItemId: tiramisu.id, course: 1 },
    })
  ).json();
  order = (
    await (
      await request.post(`${API}/orders/${order.id}/send`, {
        headers: staff,
        data: { version: order.version },
      })
    ).json()
  ).order;
  await request.post(`${API}/orders/${order.id}/payments`, {
    headers: staff,
    data: { method: 'cash', amountMinor: order.totalMinor, tenderedMinor: 2000 },
  });

  // Paid out $8.90 for milk: Marco needs Ana's PIN.
  await page.getByRole('button', { name: 'Cash out' }).click();
  const pad = page.getByRole('group', { name: 'Amount keypad' });
  for (const key of ['8', 'Decimal point', '9', '0'])
    await pad.getByRole('button', { name: key, exact: true }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  const approve = page.getByRole('dialog', { name: 'Manager approval needed' });
  await approve.getByRole('radio', { name: 'Other' }).click();
  await approve.getByLabel('Other reason').fill('Milk');
  await approve.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await page.keyboard.type('4321');
  await approve.getByRole('button', { name: 'Approve cash out' }).click();
  await expect(page.getByRole('region', { name: 'Drawer' })).toContainText('Paid out (Milk)−$8.90');

  // Close: count blind, $29.00 short of expected, so Ana confirms.
  const expected = 15_000 + order.totalMinor - 890;
  const counted = expected - 2900;
  await page.getByRole('button', { name: 'Close shift', exact: true }).click();
  await expect(
    page.getByText('Blind count · expected amount hidden until you submit'),
  ).toBeVisible();
  const summary = page.getByRole('region', { name: 'Shift summary' });
  await expect(summary).not.toContainText('Expected in drawer');
  // A first count $1 lower ($30.00 short), then a recount, which needs Ana once expected was shown.
  await page.getByLabel('$1 pieces').fill(String(Math.floor(counted / 100) - 1));
  await page.getByLabel('1¢ pieces').fill(String(counted % 100));
  await expect(summary).toContainText(`Counted${money(counted - 100)}`);
  await page.getByRole('button', { name: 'Submit count' }).click();
  await expect(summary).toContainText(`Expected in drawer${money(expected)}`);
  await expect(page.getByLabel('Over or short')).toHaveText('−$30.00');
  await page.getByRole('button', { name: 'Recount' }).click();
  await page.getByLabel('$1 pieces').fill(String(Math.floor(counted / 100)));
  await expect(summary).not.toContainText('Expected in drawer');
  await page.getByRole('button', { name: 'Submit recount' }).click();
  const recount = page.getByRole('dialog', { name: 'Manager approval needed' });
  await expect(recount).toContainText('a manager approves the recount');
  await recount.getByRole('radio', { name: 'Miscounted' }).click();
  await recount.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await page.keyboard.type('4321');
  await recount.getByRole('button', { name: 'Approve recount' }).click();
  await expect(recount).toBeHidden();
  await expect(summary).toContainText(`Counted${money(counted)}`);
  await expect(summary).toContainText(`Expected in drawer${money(expected)}`);
  await expect(summary).toContainText('Paid out (milk)−$8.90');
  await expect(page.getByLabel('Over or short')).toHaveText('−$29.00');
  await expect(page.getByRole('main').getByRole('status')).toContainText(
    'Outside the $5.00 tolerance',
  );
  await page.getByRole('button', { name: 'Close shift', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Manager approval needed' });
  await confirm.getByRole('radio', { name: 'Unexplained difference' }).click();
  await confirm.getByRole('group', { name: 'Ana Costa (Manager) PIN' }).focus();
  await page.keyboard.type('4321');
  await confirm.getByRole('button', { name: 'Approve and close' }).click();

  // The Z report.
  const z = page.getByRole('article', { name: 'Z report' });
  await expect(z).toContainText('Z report · Drawer 1');
  await expect(z.getByRole('region', { name: 'Sales' })).toContainText(
    `Gross sales${money(order.totalMinor)}`,
  );
  await expect(z.getByRole('region', { name: 'Sales' })).toContainText(
    `Tax 8.875%${money(order.taxMinor)}`,
  );
  await expect(z.getByRole('region', { name: 'Payments' })).toContainText(
    `Cash · 1${money(order.totalMinor)}`,
  );
  await expect(z.getByRole('region', { name: 'Cash drawer' })).toContainText(
    `Expected${money(expected)}`,
  );
  await expect(z.getByRole('region', { name: 'Cash drawer' })).toContainText(
    `Counted${money(counted)}`,
  );
  await expect(z.getByRole('region', { name: 'Cash drawer' })).toContainText('Over / short−$29.00');
  await expect(z).toContainText('approved by Ana Costa');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'Open the cash drawer' })).toBeVisible();

  // Tidy up the kitchen ticket.
  const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
  for (const t of board.tickets.filter((t: { orderId: string }) => t.orderId === order.id))
    await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
});
