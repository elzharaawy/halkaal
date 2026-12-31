import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import path from 'node:path';
import { purgeLeave } from './purge';

// Roles made in HQ, customer segments, and asking for leave on the terminal.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function owner(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  return { authorization: `Bearer ${login.accessToken}` };
}

async function signIn(page: Page, who = OWNER) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

test('make a role by copying one, give it, and change what it may do', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const headers = await owner(request);
  const tag = Date.now().toString(36);
  const role = `Lead ${tag}`;
  const who = { email: `robin-${tag}@harbour.test`, password: 'robin-password-1' };
  try {
    await signIn(page);
    await page.goto('/staff/roles');
    const main = page.getByRole('main');
    const rows = main.getByRole('table', { name: 'Roles' });
    await expect(rows.getByRole('button', { name: 'Edit Owner' })).toHaveCount(0);
    await rows.getByRole('button', { name: 'See Owner' }).click();
    const seen = page.getByRole('dialog', { name: 'Owner' });
    await expect(seen.getByLabel('Take payments')).toBeDisabled();
    await page.keyboard.press('Escape');

    await main.getByRole('button', { name: 'New role' }).click();
    const add = page.getByRole('dialog', { name: 'New role' });
    await add.getByLabel('Name').fill(role);
    // Copied from Staff; "count stock" brings "see stock" with it, and takes it away again.
    await expect(add.getByLabel('Use the tablets')).toBeChecked();
    await add.getByLabel('Count stock').check();
    await expect(add.getByLabel('See stock, orders and bills')).toBeChecked();
    await add.getByLabel('See stock, orders and bills').uncheck();
    await expect(add.getByLabel('Count stock')).not.toBeChecked();
    await add.getByLabel('Add and change staff').check();
    await shot(page, 'roles-new');
    await add.getByRole('button', { name: 'Create role' }).click();
    await expect(add).toBeHidden();
    await expect(rows.getByRole('row', { name: new RegExp(role) })).toContainText(
      'Copied from Staff',
    );
    await shot(page, 'roles');

    // Given to somebody new.
    await page.goto('/staff');
    await main.getByRole('button', { name: 'Add staff' }).click();
    const staff = page.getByRole('dialog', { name: 'Add staff member' });
    await staff.getByLabel('Name').fill(`Robin ${tag}`);
    await staff.getByLabel('Role').click();
    await page.getByRole('option', { name: role }).click();
    await staff.getByLabel('HQ email (optional)').fill(who.email);
    await staff.getByLabel('HQ password').fill(who.password);
    await staff.getByRole('button', { name: 'Add staff' }).click();
    await expect(staff).toBeHidden();

    // Robin may add staff, with no role that can do more than Robin's.
    const robin = await (await browser.newContext()).newPage();
    await signIn(robin, who);
    await robin.goto('/staff');
    await robin.getByRole('button', { name: 'Add staff' }).click();
    await robin.getByRole('dialog').getByLabel('Role').click();
    await expect(robin.getByRole('option', { name: 'Staff', exact: true })).toBeVisible();
    await expect(robin.getByRole('option', { name: /Manager|Owner|Bookkeeper/ })).toHaveCount(0);
    await robin.keyboard.press('Escape');
    await robin.keyboard.press('Escape');
    await robin.getByRole('link', { name: 'View Ana Costa' }).click();
    await expect(robin.getByRole('heading', { name: 'Ana Costa' })).toBeVisible();
    await expect(robin.getByRole('button', { name: 'Manage' })).toHaveCount(0);

    // Taken away again while Robin is signed in: the next page is refused, another one opens.
    await page.goto('/staff/roles');
    await rows.getByRole('button', { name: `Edit ${role}` }).click();
    const edit = page.getByRole('dialog', { name: `Edit ${role}` });
    await edit.getByLabel('Add and change staff').uncheck();
    await edit.getByLabel('See sales and staff reports').check();
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    expect((await robin.goto('/staff'))?.status()).toBe(403);
    expect((await robin.goto('/reports'))?.status()).toBe(200);
    await robin.context().close();

    await rows.getByRole('button', { name: `Delete ${role}` }).click();
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Delete role' }),
    ).toBeDisabled();
  } finally {
    const { staff } = await (await request.get(`${API}/staff`, { headers })).json();
    for (const m of staff.filter((s: { displayName: string }) => s.displayName.endsWith(tag)))
      await request.patch(`${API}/staff/${m.membershipId}`, {
        headers,
        data: { roleKey: 'staff', isActive: false },
      });
    const { roles } = await (await request.get(`${API}/roles`, { headers })).json();
    for (const r of roles.filter((x: { name: string }) => x.name.endsWith(tag)))
      await request.delete(`${API}/roles/${r.id}`, { headers });
  }
});

test('save a customer segment, see who agreed to offers, and export it', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const headers = await owner(request);
  const tag = Date.now().toString(36);
  const { locations } = await (await request.get(`${API}/locations`, { headers })).json();
  const { businessId } = locations.find((l: { name: string }) => l.name === 'Camden High St');
  const made: string[] = [];
  const name = `E2E new ${tag}`;
  try {
    for (const [who, offersOk] of [
      ['Yes', true],
      ['No', false],
    ] as const) {
      const c = await request.post(`${API}/businesses/${businessId}/customers`, {
        headers,
        data: {
          name: `${who} ${tag}`,
          email: `${who.toLowerCase()}-${tag}@guests.test`,
          consent: true,
          offersOk,
        },
      });
      made.push((await c.json()).id);
    }
    await signIn(page);
    await page.goto('/customers/segments');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'New segment' }).click();
    const dialog = page.getByRole('dialog', { name: 'New segment' });
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByRole('button', { name: 'Save segment' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Choose at least one rule');
    await dialog.getByLabel('Last visit').selectOption('never');
    await shot(page, 'segment-new');
    await dialog.getByRole('button', { name: 'Save segment' }).click();
    await expect(dialog).toBeHidden();
    await shot(page, 'segments');
    await main.getByRole('link', { name: `Open ${name}` }).click();
    await main.getByLabel('Search this segment').fill(tag);
    await page.keyboard.press('Enter');
    const table = main.getByRole('table', { name: 'Customers in this segment' });
    await expect(table.getByRole('row', { name: new RegExp(`Yes ${tag}`) })).toContainText(
      'Agreed',
    );
    await expect(table.getByRole('row', { name: new RegExp(`No ${tag}`) })).toContainText(
      'Not agreed',
    );
    await shot(page, 'segment');
    await main.getByRole('link', { name: 'Agreed to offers' }).click();
    await expect(table.getByRole('row')).toHaveCount(2);

    // The file is the page: the filter, the search and the date they agreed.
    await main.getByRole('button', { name: 'Export' }).click();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'CSV' }).click(),
    ]);
    const chunks: Buffer[] = [];
    for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
    const csv = Buffer.concat(chunks).toString('utf8');
    expect(csv).toContain('Agreed to offers by e-mail');
    expect(csv).toMatch(new RegExp(`Yes ${tag},.*,Yes,\\d{4}-\\d{2}-\\d{2}`));
    expect(csv).not.toContain(`No ${tag}`);

    await main.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete segment' }).click();
    await expect(page).toHaveURL(/\/customers\/segments$/);
    await expect(main).not.toContainText(name);
  } finally {
    const { segments } = await (
      await request.get(`${API}/businesses/${businessId}/customer-segments`, { headers })
    ).json();
    for (const s of segments.filter((x: { name: string }) => x.name === name))
      await request.delete(`${API}/customer-segments/${s.id}`, { headers });
    for (const id of made) await request.delete(`${API}/customers/${id}`, { headers });
  }
});

let started = new Date();
let marcoId: string | null = null;
test.afterEach(async () => {
  if (marcoId) await purgeLeave(marcoId, started);
  marcoId = null;
});

test('ask for leave on the terminal, answered in HQ', async ({ page, request }) => {
  test.setTimeout(90_000);
  started = new Date();
  const headers = await owner(request);
  const { staff } = await (await request.get(`${API}/terminal/staff`, { headers: DEVICE })).json();
  marcoId = staff.find((s: { displayName: string }) => s.displayName === 'Marco Rossi')
    .membershipId as string;
  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);

  await page.setViewportSize({ width: 1194, height: 834 });
  await page.goto(TERMINAL);
  await page.getByRole('button', { name: /Marco Rossi/ }).click();
  await page.getByRole('group', { name: 'Enter your PIN' }).focus();
  await page.keyboard.type('1234');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Clock in / out' }).click();
  await page.getByRole('button', { name: 'Ask for leave' }).click();
  await page.getByRole('radio', { name: /Unpaid/ }).click();
  await page.getByLabel('From').fill(day);
  await page.getByLabel('Hours').fill('6');
  await page.getByLabel('Note (optional)').fill('E2E dentist');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText('Your manager decides');
  const mine = page.getByRole('list', { name: 'My requests' });
  await expect(mine.getByRole('listitem').first()).toContainText('6 hours');
  await expect(mine.getByRole('listitem').first()).toContainText('Waiting');
  await shot(page, 'terminal-leave');

  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const { pending } = await (
    await request.get(`${API}/locations/${locationId}/leave`, { headers })
  ).json();
  const asked = pending.find((p: { note: string | null }) => p.note === 'E2E dentist');
  expect(asked).toMatchObject({ personName: 'Marco Rossi', requestedByName: 'Marco Rossi' });
  const no = await request.post(`${API}/leave-requests/${asked.id}/reject`, {
    headers,
    data: { reason: 'We are short that day' },
  });
  expect(no.ok(), await no.text()).toBe(true);
  await page.getByRole('button', { name: 'Clock', exact: true }).click();
  await page.getByRole('button', { name: 'Ask for leave' }).click();
  await expect(mine.getByRole('listitem').first()).toContainText('We are short that day');
});
