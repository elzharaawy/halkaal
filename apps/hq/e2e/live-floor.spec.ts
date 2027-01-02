import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { E2E_CATEGORY, e2eMenu } from './menu';
import { openPage } from './nav';

// HQ > Live floor and Menus > Bulk edit, with what the terminal shows of both.

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const TERMINAL_TOKEN = process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token';

const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  const picker = page.getByRole('combobox', { name: 'Location' });
  if (await picker.isEnabled()) {
    await picker.click();
    await page.getByRole('option', { name: 'Camden High St', exact: true }).click();
  }
  await expect(picker).toContainText('Camden High St');
}

async function terminal(page: Page) {
  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your PIN' }).focus();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Floor plan' })).toBeVisible();
}

test('live floor: a table that asked for the bill on the terminal shows in HQ, and is moved', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const login = await request.post(`${API}/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: { 'x-device-token': TERMINAL_TOKEN } })
  ).json();
  const items = await e2eMenu(request, API, headers, locationId);
  const run = Date.now().toString(36).slice(-4);
  const area = `E2E room ${run}`;
  const [one, two] = [`${run}-1`, `${run}-2`];
  for (const [i, name] of [one, two].entries()) {
    const made = await request.post(`${API}/locations/${locationId}/tables`, {
      headers,
      data: { name, area, seats: 4, posX: 25 + i * 40, posY: 30 },
    });
    expect(made.status(), await made.text()).toBe(201);
  }
  const till = await (await browser.newContext()).newPage();
  try {
    await terminal(till);
    await till.getByRole('tab', { name: area }).click();
    await till.getByRole('button', { name: `Table ${one}, free` }).click();
    await till.getByRole('button', { name: `Open table ${one}` }).click();
    await till.getByRole('button', { name: '3', exact: true }).click();
    await till.getByRole('tab', { name: E2E_CATEGORY, exact: true }).click();
    await till.getByRole('button', { name: new RegExp(`^${items.lasagne.name}`) }).click();
    await till.getByRole('button', { name: /^Send to kitchen \(1\)/ }).click();
    await till.getByRole('button', { name: 'Bill asked for' }).click();
    const order = till.getByRole('complementary', { name: 'Order' });
    await expect(order.getByText('Bill requested', { exact: true })).toBeVisible();
    await shot(till, 'terminal-order-bill-requested');
    await till.getByRole('button', { name: 'Floor', exact: true }).click();
    await expect(
      till.getByRole('button', { name: new RegExp(`^Table ${one}, .*, bill requested$`) }),
    ).toBeVisible();
    await shot(till, 'terminal-bill-requested');

    await signIn(page);
    await openPage(page, 'Operations', 'Live floor');
    await expect(page.getByRole('main')).toContainText(/\d+ of \d+ tables seated/);
    await page.getByRole('tab', { name: area }).click();
    const map = page.getByRole('region', { name: area });
    await map.getByRole('button', { name: `Table ${one}, Bill requested, 3 covers` }).click();
    const panel = page.getByRole('region', { name: 'Table', exact: true });
    await expect(panel).toContainText('Marco Rossi');
    await expect(panel).toContainText(/fired \d\d:\d\d/);
    await expect(panel.getByRole('listitem')).toContainText(`1× ${items.lasagne.name}`);
    await expect(panel.getByRole('listitem')).toContainText(/Cooking \d+m/);
    await expect(panel).toContainText('$20.69'); // $19.00 + 8.875%
    await shot(page, 'live-floor');

    await panel.getByRole('link', { name: 'Open order' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText(`Table ${one}`);
    expect(new URL(page.url()).searchParams.get('order')).not.toBeNull();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    await panel.getByRole('button', { name: 'Move' }).click();
    const dialog = page.getByRole('dialog', { name: `Move table ${one}` });
    await dialog.getByLabel('Free table').selectOption({ label: `${two} · ${area} · 4 seats` });
    await dialog.getByRole('button', { name: 'Move order' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      map.getByRole('button', { name: `Table ${two}, Bill requested, 3 covers` }),
    ).toBeVisible();
    await expect(till.getByRole('button', { name: `Table ${one}, free` })).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    await till.context().close();
    const floor = await (
      await request.get(`${API}/locations/${locationId}/floor`, { headers })
    ).json();
    for (const t of floor.tables as { area: string; order: { id: string } | null }[]) {
      if (t.area !== area || !t.order) continue;
      const order = await (await request.get(`${API}/orders/${t.order.id}`, { headers })).json();
      let { version } = order;
      for (const l of order.lines) {
        const res = await request.delete(
          `${API}/orders/${order.id}/lines/${l.id}?version=${version}&reason=e2e`,
          { headers },
        );
        if (res.ok()) version = (await res.json()).version;
      }
      await request.post(`${API}/orders/${order.id}/cancel`, { headers, data: { version } });
    }
    const gone = await request.post(`${API}/locations/${locationId}/areas/remove`, {
      headers,
      data: { area, moveTo: null },
    });
    expect(gone.status(), await gone.text()).toBe(200);
  }
});

test('bulk edit: nothing changes until the preview is saved, then the terminal sells by it', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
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
    const tile = (key: keyof typeof items) =>
      till.getByRole('button', { name: new RegExp(`^${items[key].name}`) });
    await expect(tile('lasagne')).toContainText('$19.00');

    await signIn(page);
    await openPage(page, 'Menus', 'Bulk edit');
    await page.getByRole('searchbox', { name: 'Search items' }).fill('E2E');
    const cell = (key: keyof typeof items) =>
      page.getByRole('textbox', { name: `Price · Camden High St, ${items[key].name}` });
    // An empty cell follows the standard price and shows it.
    await expect(cell('lasagne')).toHaveAttribute('placeholder', '19.00');
    await cell('lasagne').fill('abc');
    const bar = page.getByRole('region', { name: 'Unsaved changes' });
    await expect(bar).toContainText('can’t be read');
    await expect(bar.getByRole('button', { name: 'Preview changes' })).toBeDisabled();
    await cell('lasagne').fill('21');
    await page
      .getByRole('switch', { name: `On sale · Camden High St, ${items.tiramisu.name}` })
      .click();

    // The espresso and the bruschetta together: 10% more there.
    for (const key of ['espresso', 'bruschetta'] as const)
      await page.getByRole('checkbox', { name: `Select ${items[key].name}` }).check();
    const many = page.getByRole('form', { name: 'Change the selected items' });
    await many.getByLabel('Column to change').selectOption({ label: 'Price · Camden High St' });
    await many.getByLabel('New price or change').fill('+10%');
    await many.getByRole('button', { name: 'Apply' }).click();
    await expect(cell('espresso')).toHaveValue('4.40');
    await expect(cell('bruschetta')).toHaveValue('9.90');
    await expect(bar).toContainText('4 unsaved changes across 4 items');
    await shot(page, 'menu-bulk-edit');

    await bar.getByRole('button', { name: 'Preview changes' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save 4 changes?' });
    const row = (name: string) =>
      dialog.getByRole('table', { name: 'Preview' }).getByRole('row').filter({ hasText: name });
    await expect(row(items.lasagne.name)).toContainText('$19.00 (standard)');
    await expect(row(items.lasagne.name)).toContainText('$21.00');
    await expect(row(items.tiramisu.name)).toContainText('Sold out');
    await shot(page, 'menu-bulk-preview');
    // Only looked at: the till still sells at the old price.
    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(tile('lasagne')).toContainText('$19.00');
    await bar.getByRole('button', { name: 'Preview changes' }).click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Saved 4 changes.' })).toBeVisible();
    await expect(cell('lasagne')).toHaveValue('21.00');

    await expect(tile('lasagne')).toContainText('$21.00', { timeout: 25_000 });
    await expect(tile('espresso')).toContainText('$4.40');
    await expect(tile('tiramisu')).toHaveCount(0);
  } finally {
    await till.context().close();
    await e2eMenu(request, API, headers, locationId); // the standard prices, all on sale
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
