import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { E2E_CATEGORY, e2eMenu } from './menu';
import { openPage } from './nav';

// HQ > Tables, Item availability and Your profile, and what the terminal shows of the first two.

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';

/** Pictures for docs/design/08 sidebar: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function signIn(page: Page, { email, password } = OWNER) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

async function atCamden(page: Page) {
  const picker = page.getByRole('combobox', { name: 'Location' });
  if (await picker.isEnabled()) {
    await picker.click();
    await page.getByRole('option', { name: 'Camden High St', exact: true }).click();
  }
  await expect(picker).toContainText('Camden High St');
}

/** Marco on the seeded terminal, at the floor. */
async function terminal(page: Page) {
  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your PIN' }).focus();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Floor plan' })).toBeVisible();
}

test('tables: an area is added, a table moved, edited and removed, never with an open order', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(90_000);
  const login = await request.post(`${API}/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const run = Date.now().toString(36).slice(-5);
  const area = `E2E patio ${run}`;
  const prefix = `${run.slice(-2)}-`;
  const till = await (await browser.newContext()).newPage();
  try {
    await signIn(page);
    await atCamden(page);
    await openPage(page, 'Operations', 'Tables');
    await expect(page.getByRole('heading', { name: 'Tables', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add area' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Area name').fill(area);
    await dialog.getByLabel('Tables', { exact: true }).fill('2');
    await dialog.getByLabel('Table names start with (optional)').fill(`${prefix}`);
    await dialog.getByRole('button', { name: 'Add area' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('tab', { name: area }).click();
    const rows = page.getByTestId('table-row');
    await expect(rows).toHaveCount(2);

    // Drag the first one, nudge it with the keyboard; the place is kept.
    const map = page.getByRole('region', { name: 'Floor plan' });
    const first = map.getByRole('button', { name: `Table ${prefix}1,` });
    await first.scrollIntoViewIfNeeded();
    const [from, box] = [(await first.boundingBox())!, (await map.boundingBox())!];
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 8 });
    const saved = page.waitForResponse((r) => r.request().method() === 'POST');
    await page.mouse.up();
    await saved;
    await expect(dialog).toHaveCount(0); // a drag is not a click
    type Plan = { tables: { id: string; name: string; posX: number; posY: number }[] };
    const plan = async () =>
      (
        (await (
          await request.get(`${API}/locations/${locationId}/tables`, { headers })
        ).json()) as Plan
      ).tables.find((t) => t.name === `${prefix}1`)!;
    const dropped = await plan();
    expect(dropped.posX).toBeGreaterThan(50);
    expect(dropped.posY).toBeGreaterThan(40);
    await first.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await plan()).posX).toBe(dropped.posX - 1);

    // The area gets a background and a few words; both stay when it is renamed.
    await page.getByRole('button', { name: 'Background', exact: true }).click();
    await expect(dialog.getByRole('radio', { name: 'Plain' })).toBeChecked();
    await dialog.getByRole('radio', { name: 'Garden with umbrellas' }).check();
    await dialog.getByLabel('Short description (optional)').fill('Seats under umbrellas');
    await shot(page, 'tables-background');
    await dialog.getByRole('button', { name: 'Save background' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(map.locator('[data-room=garden]')).toBeVisible();
    await page.getByRole('button', { name: 'Rename area' }).click();
    await dialog.getByLabel('Area name').fill(`${area} 2`);
    await dialog.getByRole('button', { name: 'Rename area' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('tab', { name: `${area} 2` }).click();
    await expect(map.locator('[data-room=garden]')).toBeVisible();
    await page.getByRole('button', { name: 'Rename area' }).click();
    await dialog.getByLabel('Area name').fill(area);
    await dialog.getByRole('button', { name: 'Rename area' }).click();
    await expect(dialog).toHaveCount(0);

    // The terminal has the new area.
    await terminal(till);
    await till.getByRole('tab', { name: area }).click();
    const room = till.getByRole('region', { name: 'Floor plan' });
    await expect(room).toContainText('Seats under umbrellas');
    await expect(room.locator('[data-room=garden]')).toHaveAttribute('aria-hidden', 'true');
    await till.getByRole('button', { name: `Table ${prefix}1, free` }).click();
    await till.getByRole('button', { name: `Open table ${prefix}1` }).click();
    await till.getByRole('button', { name: '2', exact: true }).click();
    // The order screen (the dialog before it is titled with the table too).
    await expect(till.getByRole('complementary', { name: 'Order' })).toContainText(`${prefix}1`);

    // With its order open the table can be renamed, not removed.
    await page.reload();
    await page.getByRole('tab', { name: area }).click();
    await expect(rows.first()).toContainText(/Order #\d+/);
    await shot(page, 'tables');
    await page.getByRole('button', { name: `Remove table ${prefix}1` }).click();
    await expect(dialog).toContainText('Finish or cancel it first');
    await expect(dialog.getByRole('button', { name: 'Remove table' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: `Edit table ${prefix}1` }).click();
    await dialog.getByLabel('Name or number').fill(`${prefix}9`);
    await dialog.getByLabel('Seats').fill('6');
    await dialog.getByRole('button', { name: 'Save table' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rows.filter({ hasText: `${prefix}9` })).toContainText('6');

    // The other one goes, and leaves the tablet.
    await page.getByRole('button', { name: `Remove table ${prefix}2` }).click();
    await dialog.getByRole('button', { name: 'Remove table' }).click();
    await expect(rows).toHaveCount(1);
    await till.getByRole('button', { name: 'Floor', exact: true }).click();
    await expect(till.getByRole('button', { name: `Table ${prefix}9, open order` })).toBeVisible({
      timeout: 15_000,
    });
    await expect(till.getByRole('button', { name: `Table ${prefix}2, free` })).toHaveCount(0);
  } finally {
    await till.context().close();
    // Cancel what is open there, then take the area away.
    const floor = await (
      await request.get(`${API}/locations/${locationId}/floor`, { headers })
    ).json();
    for (const t of floor.tables as { area: string; order: { id: string } | null }[])
      if (t.area === area && t.order) {
        const order = await (await request.get(`${API}/orders/${t.order.id}`, { headers })).json();
        await request.post(`${API}/orders/${order.id}/cancel`, {
          headers,
          data: { version: order.version },
        });
      }
    const gone = await request.post(`${API}/locations/${locationId}/areas/remove`, {
      headers,
      data: { area, moveTo: null },
    });
    expect([200, 404]).toContain(gone.status());
  }
});

test('an item marked sold out in HQ leaves an order already open on the terminal, and comes back', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(90_000);
  const login = await request.post(`${API}/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const items = await e2eMenu(request, API, headers, locationId);
  const till = await (await browser.newContext()).newPage();
  try {
    await terminal(till);
    await till.getByRole('button', { name: 'Takeaway', exact: true }).click();
    await till.getByRole('button', { name: 'Start order' }).click();
    await till.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    const tile = till.getByRole('button', { name: new RegExp(`^${items.lasagne.name}`) });
    await expect(tile).toBeVisible();

    await signIn(page);
    await atCamden(page);
    await openPage(page, 'Menus', 'Item availability');
    await page.getByRole('searchbox', { name: 'Search items' }).fill('E2E');
    const row = page.getByTestId('availability-row').filter({ hasText: items.lasagne.name });
    await row.getByRole('button', { name: `Mark ${items.lasagne.name} sold out` }).click();
    await expect(row.getByText('Sold out', { exact: true })).toBeVisible();
    await shot(page, 'item-availability');
    await expect(tile).toHaveCount(0, { timeout: 25_000 });
    await page.getByRole('tab', { name: /^Sold out/ }).click();
    await row.getByRole('button', { name: `Put ${items.lasagne.name} back on sale` }).click();
    await expect(row).toHaveCount(0);
    await expect(tile).toBeVisible({ timeout: 25_000 });
  } finally {
    await till.context().close();
    await e2eMenu(request, API, headers, locationId); // back on sale
    const floor = await (
      await request.get(`${API}/locations/${locationId}/floor`, { headers })
    ).json();
    for (const o of floor.takeaways as { id: string; version: number; lines: unknown[] }[])
      if (o.lines.length === 0)
        await request.post(`${API}/orders/${o.id}/cancel`, {
          headers,
          data: { version: o.version },
        });
  }
});

test('your profile: a new name, and a new password that signs out your other browser', async ({
  page,
  request,
  browser,
}) => {
  const login = await request.post(`${API}/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const me = {
    email: `e2e-profile-${Date.now().toString(36)}@harbour.test`,
    password: 'member-password-1',
  };
  const made = await request.post(`${API}/staff`, {
    headers,
    data: { displayName: 'E2E Robin', roleKey: 'staff', ...me },
  });
  expect(made.status(), await made.text()).toBe(201);
  const other = await (await browser.newContext()).newPage();
  try {
    await signIn(other, me);
    await signIn(page, me);
    await page.getByRole('link', { name: 'E2E Robin, your profile' }).click();
    await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
    await page.getByLabel('Name', { exact: true }).fill('E2E Robin Park');
    await page.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByRole('link', { name: 'E2E Robin Park, your profile' })).toBeVisible();
    await shot(page, 'your-profile');

    const change = async (current: string, next: string, again = next) => {
      await page.getByLabel('Current password').fill(current);
      await page.getByLabel('New password', { exact: true }).fill(next);
      await page.getByLabel('New password again').fill(again);
      await page.getByRole('button', { name: 'Change password' }).click();
    };
    await change(me.password, 'new-member-password', 'new-member-passwort');
    await expect(page.getByRole('alert')).toContainText('not the same');
    await change('not-my-password', 'new-member-password');
    await expect(page.getByRole('alert')).toContainText('current password is not right');
    await change(me.password, 'new-member-password');
    await expect(page.getByText('Password changed.')).toBeVisible();
    await expect(page.getByLabel('Current password')).toHaveValue('');

    // This browser goes on; the other one is signed out by its next page.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
    await other.goto('/leave');
    await expect(other).toHaveURL(/\/login/);
    await signIn(other, { ...me, password: 'new-member-password' });
  } finally {
    await other.context().close();
  }
});
