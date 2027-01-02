import { expect, test, type Page } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`;
const unique = (prefix: string) => `${prefix} ${Date.now().toString(36)}`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

test('signed-out visitors are sent to the sign-in page, and bad passwords are refused', async ({
  page,
}) => {
  await page.goto('/staff');
  await expect(page).toHaveURL(/\/login\?next=%2Fstaff/);

  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Incorrect email or password.');
});

test('sign in, see the design system, toggle dark mode, sign out', async ({ page }) => {
  await page.goto('/login?next=/locations');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // returns to where the visitor was heading
  await expect(page.getByRole('heading', { name: 'Locations' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Camden High St', exact: true })).toBeVisible();

  // The primary colour token reaches the primary button.
  const bg = await page
    .getByRole('button', { name: 'Add location' })
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe('rgb(15, 118, 110)');

  await page.getByRole('button', { name: 'Template Customizer' }).click();
  const drawer = page.getByRole('dialog', { name: 'Template Customizer' });
  await drawer
    .getByRole('radiogroup', { name: 'Theme mode' })
    .getByRole('radio', { name: 'Dark' })
    .click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/locations');
  await expect(page).toHaveURL(/\/login/); // the session really ended
});

test('add and edit a location, then switch to it', async ({ page }) => {
  await signIn(page);
  const name = unique('Soho');

  await page.goto('/locations');
  await page.getByRole('button', { name: 'Add location' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('City').fill('London');
  await page.getByRole('button', { name: 'Add location' }).last().click();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();

  await page.getByRole('button', { name: `Edit ${name}` }).click();
  await page.getByRole('dialog').getByLabel('Postcode').fill('W1D 3QU');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText('W1D 3QU');

  // Location switcher scopes the staff page to that venue.
  await page.getByRole('combobox', { name: 'Location' }).click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
    page.getByRole('option', { name, exact: true }).click(),
  ]);
  await page.goto('/staff');
  await expect(
    page.getByText(`Your team at ${name}: who is working, their shifts and their access.`),
  ).toBeVisible();
  // Nobody of its own yet: only people who have all locations (not Marco Rossi from Camden High St).
  const people = page.getByRole('table', { name: 'Staff' }).locator('tbody').getByRole('row');
  await expect(people.first()).toBeVisible();
  await expect(people.filter({ hasText: 'Marco Rossi' })).toHaveCount(0);

  await page.getByRole('combobox', { name: 'Location' }).click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
    page.getByRole('option', { name: 'All locations' }).click(),
  ]);
  await expect(page.getByText('Everyone you manage, across all locations.')).toBeVisible();
  await expect(people.filter({ hasText: 'Marco Rossi' })).toHaveCount(1);
});

test('add a staff member, reset their PIN', async ({ page }) => {
  await signIn(page);
  const name = unique('Waiter');

  await page.goto('/staff');
  await page.getByRole('button', { name: 'Add staff' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Terminal PIN').fill('4821');
  await page.getByRole('button', { name: 'Add staff' }).last().click();
  await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();

  await page.getByRole('link', { name: `View ${name}` }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.getByRole('button', { name: 'Manage' }).click();
  await page.getByLabel('New terminal PIN').fill('9137');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.getByText('PIN changed.')).toBeVisible();
});

test('pair a device with a one-time code, then revoke it', async ({ page, request }) => {
  await signIn(page);
  const name = unique('Bar tablet');

  await page.goto('/devices');
  await page.getByRole('button', { name: 'Pair a device' }).click();
  await page.getByLabel('Device name').fill(name);
  await page.getByRole('button', { name: 'Create code' }).click();
  const code = (await page.getByLabel('Pairing code').textContent())?.trim() ?? '';
  expect(code).toMatch(/^\d{6}$/);
  await page.getByRole('button', { name: 'Done' }).click();

  // The device side: exchange the code once.
  const paired = await request.post(`${API}/api/v1/devices/pair`, { data: { code } });
  expect(paired.ok()).toBe(true);
  const { deviceToken } = await paired.json();
  expect((await request.post(`${API}/api/v1/devices/pair`, { data: { code } })).status()).toBe(404);

  await page.reload();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Paired');
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: `Revoke ${name}` }).click();
  await expect(row).toContainText('Revoked');

  const after = await request.get(`${API}/api/v1/terminal/staff`, {
    headers: { 'x-device-token': deviceToken },
  });
  expect(after.status()).toBe(401);
});

test('build a menu item with a modifier group, then see it on the POS menu', async ({
  page,
  request,
}) => {
  await signIn(page);
  const group = unique('Sauce');
  const item = unique('Steak');

  await page.goto('/menu/modifiers');
  await page.getByRole('button', { name: 'Add group' }).click();
  await page.getByLabel('Group name').fill(group);
  await page.getByLabel('Option 1 name').fill('Pepper');
  await page.getByLabel('Option 1 price change').fill('1.50');
  await page.getByRole('button', { name: 'Add option' }).click();
  await page.getByLabel('Option 2 name').fill('Béarnaise');
  await page.getByLabel('Option 2 price change').fill('2.00');
  await page.getByRole('button', { name: 'Add group', exact: true }).last().click();
  await expect(page.getByRole('row', { name: new RegExp(group) })).toContainText('Pepper $1.50');

  await page.goto('/menu');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill(item);
  await page.getByLabel('Price ($, before tax)').fill('abc');
  // The panel's own button: while the page reloads after a save it reads "Saving…", and a page-wide "Add item" would
  // then match the header's button instead (the second save never went out).
  const save = page
    .getByRole('region', { name: 'New item' })
    .getByRole('button', { name: 'Add item' });
  await save.click();
  await expect(page.getByRole('alert')).toHaveText('Enter a price like 12.50');
  await page.getByLabel('Price ($, before tax)').fill('21.50');
  await page.getByLabel(group).check();
  await save.click();
  // The new item appears as a card in its category; the edit panel closes.
  const card = page.getByRole('button', { name: new RegExp(item) });
  await expect(card).toContainText('$21.50');
  await expect(card).toContainText('1 modifier group');
  await expect(page.getByRole('region', { name: 'New item' })).toHaveCount(0);
  await card.click();
  await expect(page.getByRole('region', { name: `Edit ${item}` })).toBeVisible();

  // The POS menu served to the terminal has the resolved price and options.
  const login = await request.post(`${API}/api/v1/auth/login`, { data: OWNER });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const { locations } = await (await request.get(`${API}/api/v1/locations`, { headers })).json();
  const pos = await (
    await request.get(`${API}/api/v1/locations/${locations[0].id}/menu`, { headers })
  ).json();
  const served = pos.categories
    .flatMap((c: { items: { name: string }[] }) => c.items)
    .find((i: { name: string }) => i.name === item);
  expect(served.priceMinor).toBe(2150);
  expect(served.modifierGroups[0].options.map((o: { name: string }) => o.name)).toEqual([
    'Pepper',
    'Béarnaise',
  ]);
});

test('business settings show US dollars and the 8.875% sales tax', async ({ page }) => {
  await signIn(page);
  await page.goto('/menu/setup');
  await expect(page.getByLabel('Rate of Sales tax (%)')).toHaveValue('8.875');
  await page.getByLabel('New tax rate').fill('Reduced');
  await page.getByLabel('Rate %').fill('abc');
  await page.getByLabel('Rate %').press('Enter');
  await expect(page.getByRole('alert')).toContainText('Rate must be between 0% and 100%');

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Taxes & currency' })).toBeVisible();
  await expect(page.getByText('USD · US dollar')).toBeVisible();
  await expect(page.getByRole('cell', { name: '8.875%' })).toBeVisible();
  const taxId = `12-${Date.now().toString().slice(-7)}`;
  await page.getByLabel('Tax ID').fill(taxId);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await page.reload();
  await expect(page.getByLabel('Tax ID')).toHaveValue(taxId);
  await expect(page.getByText(/VAT/)).toHaveCount(0);
});

test('name the courses: add a fourth, then take it away again', async ({ page }) => {
  await signIn(page);
  await page.goto('/menu/setup');
  const courses = page.locator('form').filter({ has: page.getByLabel('Course 1 name') });
  await expect(page.getByLabel('Course 1 name')).toHaveValue('Starters');
  await expect(page.getByLabel('Course 3 name')).toHaveValue('Desserts');
  await page.getByLabel('Course 4 name').fill('Cheese');
  await courses.getByRole('button', { name: 'Save courses' }).click();
  await expect(courses.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Course 4 name')).toHaveValue('Cheese');

  // A gap is refused: courses are numbered 1, 2, 3 ...
  await page.getByLabel('Course 2 name').fill('');
  await courses.getByRole('button', { name: 'Save courses' }).click();
  await expect(courses.getByRole('alert')).toContainText('Fill the gaps');

  await page.getByLabel('Course 2 name').fill('Mains');
  await page.getByLabel('Course 4 name').fill('');
  await courses.getByRole('button', { name: 'Save courses' }).click();
  await expect(courses.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Course 4 name')).toHaveValue('');
});
