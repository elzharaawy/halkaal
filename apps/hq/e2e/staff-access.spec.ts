import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// "All locations" for staff: given in Add staff, changed under Manage, and what it opens.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const PASSWORD = 'all-locations-password';
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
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
const as = async (browser: Browser, email: string) => {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, { email, password: PASSWORD });
  return page;
};

test('a bookkeeper, a payroll admin and a second owner get all locations', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(180_000);
  const tag = Date.now().toString(36);
  const headers = await owner(request);
  const emailOf = (who: string) => `${who}-${tag}@harbour.test`;
  const add = async (who: string, role: string, all: boolean) => {
    await page.getByRole('main').getByRole('button', { name: 'Add staff' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add staff member' });
    await dialog.getByLabel('Name').fill(`${who} ${tag}`);
    await dialog.getByLabel('Role').click();
    await page.getByRole('option', { name: role, exact: true }).click();
    if (all) {
      await dialog.getByLabel('Location').click();
      await page.getByRole('option', { name: 'All locations' }).click();
      await expect(dialog.getByLabel('Terminal PIN')).toBeDisabled();
    }
    await dialog.getByLabel('HQ email').fill(emailOf(who));
    await dialog.getByLabel('HQ password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Add staff' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: new RegExp(`${who} ${tag}`) })).toBeVisible();
  };
  let entryId: string | undefined;
  try {
    await signIn(page);
    await page.goto('/staff');
    await add('bea', 'Bookkeeper', true);
    await expect(page.getByRole('row', { name: new RegExp(`bea ${tag}`) })).toContainText(
      'All locations',
    );
    await add('pat', 'Payroll admin', false);
    await add('olive', 'Owner', true);

    const bea = await as(browser, emailOf('bea'));
    expect((await bea.goto('/finance/journal/new'))?.status()).toBe(200);
    await bea.getByLabel('Reference').fill(`E2E bookkeeper ${tag}`);
    await bea.getByLabel('Account of line 1').selectOption({ label: '6300 Cleaning and supplies' });
    await bea.getByLabel('Debit of line 1').fill('640.00');
    await bea.getByLabel('Account of line 2').selectOption({ label: '2300 Accounts payable' });
    await bea.getByLabel('Credit of line 2').fill('640.00');
    await bea.getByRole('button', { name: 'Post journal' }).click();
    await expect(bea.getByRole('heading', { name: /^JE-\d{6}$/ })).toBeVisible();
    entryId = new URL(bea.url()).pathname.split('/').pop();
    expect((await bea.goto('/payroll'))?.status()).toBe(403);
    await bea.context().close();

    // Added at one location by mistake: put right under Manage, and it counts at once.
    const pat = await as(browser, emailOf('pat'));
    expect((await pat.goto('/payroll'))?.status()).toBe(403);
    await page.getByRole('button', { name: `Manage pat ${tag}` }).click();
    const sheet = page.getByRole('dialog', { name: `pat ${tag}` });
    await sheet.getByLabel('Location').click();
    await page.getByRole('option', { name: 'All locations' }).click();
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet.getByText('Saved.')).toBeVisible();
    expect((await pat.goto('/payroll'))?.status()).toBe(200);
    await expect(pat.getByRole('heading', { name: 'Payroll' })).toBeVisible();
    await pat.context().close();

    const olive = await as(browser, emailOf('olive'));
    expect((await olive.goto('/finance/accounts'))?.status()).toBe(200);
    expect((await olive.goto('/payroll'))?.status()).toBe(200);
    await olive.context().close();
  } finally {
    if (entryId) {
      const { entry } = await (
        await request.get(`${API}/journal-entries/${entryId}`, { headers })
      ).json();
      await request.post(`${API}/journal-entries/${entryId}/reverse`, {
        headers,
        data: { entryDate: entry.entryDate, reason: 'E2E clean up' },
      });
    }
    const { staff } = await (await request.get(`${API}/staff`, { headers })).json();
    for (const m of staff.filter((s: { displayName: string }) => s.displayName.endsWith(tag)))
      await request.patch(`${API}/staff/${m.membershipId}`, {
        headers,
        data: { roleKey: 'staff', isActive: false },
      });
  }
});
