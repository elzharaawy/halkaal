import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import { darkLook, openPage, switchTo } from './nav';
import { insertBusiness, purgeBusiness, purgeRates } from './purge';

// Settings > Taxes & currency: one page, three parts that save on their own, and two kinds of people.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** The whole page: HQ scrolls inside its window, so the window is made as high as the page for it. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (!dir) return;
  const was = page.viewportSize()!;
  const more = await page.locator('main').evaluate((el) => el.scrollHeight - el.clientHeight);
  await page.setViewportSize({ width: was.width, height: was.height + more });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
  await page.setViewportSize(was);
};

test.use({ actionTimeout: 15_000 });

async function signIn(page: Page, who = OWNER) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

/** The demo business as the API has it, and a way to ask for changes as its owner. */
async function setup(request: APIRequestContext) {
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (method: string, url: string, data?: object) => {
    const res = await request.fetch(`${API}${url}`, { method, headers, data });
    expect(res.ok(), `${method} ${url}: ${await res.text()}`).toBe(true);
    return res.status() === 204 ? null : res.json();
  };
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const { locations } = await call('GET', '/locations');
  const location = locations.find((l: { id: string }) => l.id === locationId);
  const business = async (id: string) =>
    (await call('GET', '/businesses')).businesses.find((b: { id: string }) => b.id === id);
  return { call, business, location: location as { id: string; businessId: string; name: string } };
}

/** The fields of the page, by what a person sees. */
const fieldsOf = (page: Page) => {
  const main = page.getByRole('main');
  const second = main.getByRole('region', { name: 'Second currency' });
  return {
    main,
    second,
    legal: main.getByLabel('Legal name'),
    name: main.getByLabel('Business name'),
    taxId: main.getByLabel('Tax ID (EIN)'),
    save: main.getByRole('button', { name: 'Save changes' }),
    rate: second.getByLabel('Somali shillings (SOS) for $1.00'),
    saveRate: second.getByRole('button', { name: 'Save rate' }),
    round: second.getByLabel('Round to'),
    history: second.getByRole('table', { name: 'Every rate' }).getByRole('row'),
  };
};

test('saving one part leaves what is typed in the others', async ({ page, request }) => {
  test.setTimeout(90_000);
  const since = new Date();
  const { call, business, location } = await setup(request);
  const before = await business(location.businessId);
  const tag = Date.now().toString(36);
  const f = fieldsOf(page);
  try {
    await signIn(page);
    // The old address, as in a bookmark: the part of the page it is now.
    await page.goto('/settings/second-currency');
    await expect(page).toHaveURL(/\/settings#second-currency$/);
    await expect(f.second.getByRole('heading', { name: 'Second currency' })).toBeInViewport();
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Second currency' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Taxes & currency' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const tabs = f.main.getByRole('navigation', { name: 'Settings sections' });
    await expect(tabs.getByRole('link', { name: /currency/i })).toHaveCount(1);

    // Typed and not saved: the tax ID and the legal name. Then each thing of the second currency is saved.
    await f.taxId.fill(`12-${tag}`);
    await f.legal.fill(`Typed ${tag}`);
    await f.rate.fill('571.5');
    await f.saveRate.click();
    await expect(f.history.nth(1)).toContainText('571.5');
    // A rate being typed outlives the rounding and on / off.
    await f.rate.fill('572');
    await f.round.selectOption('1,000 shillings');
    await expect(f.history.nth(1)).toContainText('1,000');
    await f.second.getByRole('button', { name: 'Turn on' }).click();
    await expect(f.second.getByRole('button', { name: 'Turn off' })).toBeEnabled();
    await expect(f.rate).toHaveValue('572');
    await expect(f.taxId).toHaveValue(`12-${tag}`);
    await expect(f.legal).toHaveValue(`Typed ${tag}`);
    expect(await business(before.id)).toEqual(before);

    // And the other way round: the business is saved, the rate being typed is not, and stays.
    await f.save.click();
    await expect(f.main.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    await expect(f.rate).toHaveValue('572');
    expect(await business(before.id)).toEqual({
      ...before,
      taxNumber: `12-${tag}`,
      legalName: `Typed ${tag}`,
    });
    await expect(f.history.nth(1)).not.toContainText('572');
    await shot(page, 'settings');
    // A refused save keeps everything too.
    await f.name.fill('   ');
    await f.save.click();
    await expect(f.main.getByRole('alert')).toBeVisible();
    await expect(f.rate).toHaveValue('572');

    for (const [name, width] of [
      ['1024', 1024],
      ['768', 768],
      ['phone', 390],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      // The page's own part scrolls, not the window.
      const wide = await f.main.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(wide, `${name}: nothing beside the screen`).toBeLessThanOrEqual(0);
      await shot(page, `settings-${name}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().addCookies([darkLook(page)]);
    await page.goto('/settings');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await shot(page, 'settings-dark');
  } finally {
    await call('PUT', `/businesses/${before.id}/second-currency`, { enabled: false, step: 100 });
    await purgeRates(before.id, since);
    const { name, legalName, taxNumber, fiscalYearStartMonth } = before;
    await call('PATCH', `/businesses/${before.id}`, {
      name,
      legalName,
      taxNumber,
      fiscalYearStartMonth,
    });
  }
});

async function withRole(
  browser: Browser,
  { call, location }: Awaited<ReturnType<typeof setup>>,
  permissions: string[],
  locationId: string | null,
  work: (page: Page) => Promise<void>,
) {
  const tag = `${Date.now().toString(36)}${permissions.length}`;
  const who = { email: `set-${tag}@harbour.test`, password: 'settings-password-1' };
  const role = await call('POST', '/roles', { name: `Set ${tag}`, copyOf: 'staff', permissions });
  const person = await call('POST', '/staff', {
    displayName: `Set ${tag}`,
    roleKey: role.key,
    ...who,
    locationId,
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await signIn(page, who);
    // With one location there is nothing to choose, and HQ is on it.
    const picker = page.getByRole('combobox', { name: 'Location' });
    if (!locationId && (await picker.isEnabled())) await switchTo(page, location.name);
    await work(page);
  } finally {
    await context.close();
    await call('PATCH', `/staff/${person.membershipId ?? person.id}`, { isActive: false });
  }
}

test('each permission opens its own part, and the server keeps the rest back', async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const since = new Date();
  const api = await setup(request);
  const { businessId, id } = api.location;
  const secret = `99-${Date.now().toString(36)}`;
  const before = await api.business(businessId);
  await api.call('PATCH', `/businesses/${businessId}`, {
    taxNumber: secret,
    legalName: 'Kept LLC',
  });
  try {
    // Whoever types the day's rate, at one venue only.
    await withRole(browser, api, ['currency:rate'], id, async (page) => {
      const f = fieldsOf(page);
      await openPage(page, 'Settings', 'Taxes & currency');
      await expect(f.second).toBeVisible();
      await expect(f.main.getByRole('heading', { name: 'Taxes' })).toHaveCount(0);
      await expect(f.main.getByRole('heading', { name: 'Business' })).toHaveCount(0);
      await expect(f.save).toHaveCount(0);
      await expect(f.main).toContainText(`Applies to ${before.name}`);
      // Nor is it in anything the server sent: the page, and what it reads again after a change.
      const html = await (await page.goto('/settings'))!.text();
      for (const word of [secret, 'Kept LLC', 'taxNumber', 'Sales tax payable'])
        expect(html, word).not.toContain(word);
      const answers: string[] = [];
      page.on('response', async (r) => {
        if (r.url().includes('.data')) answers.push(await r.text().catch(() => ''));
      });
      await f.rate.fill('570');
      await f.saveRate.click();
      await expect(f.history.nth(1)).toContainText('570');
      expect(answers.join('')).not.toContain(secret);
      await expect(f.round).toBeDisabled();
      await expect(f.second.getByRole('button', { name: /^Turn o/ })).toHaveCount(0);
      await shot(page, 'settings-rate-only');
      // A form made by hand changes nothing.
      const posted = await page.request.post('/settings', {
        form: { intent: 'business', businessId, name: 'Taken over', fiscalYearStartMonth: '1' },
        headers: { origin: new URL(page.url()).origin },
      });
      expect(await posted.text()).not.toContain('Saved.');
      expect((await api.business(businessId)).name).toBe(before.name);
    });
    // Whoever manages the business, and may not type rates.
    await withRole(browser, api, ['business:manage'], null, async (page) => {
      const f = fieldsOf(page);
      await openPage(page, 'Settings', 'Taxes & currency');
      await expect(f.taxId).toHaveValue(secret);
      await expect(f.main.getByText('USD · US dollar')).toBeVisible();
      await expect(f.second).toHaveCount(0);
      await expect(f.save).toBeEnabled();
    });
    // Neither: not in the sidebar, and refused by its address, the old one too.
    await withRole(browser, api, ['pos:use'], null, async (page) => {
      await expect(page.getByRole('link', { name: 'Taxes & currency' })).toHaveCount(0);
      for (const address of ['/settings', '/settings/second-currency'])
        expect((await page.goto(address))!.status(), address).toBe(403);
    });
  } finally {
    await purgeRates(businessId, since);
    await api.call('PATCH', `/businesses/${businessId}`, {
      taxNumber: before.taxNumber,
      legalName: before.legalName,
    });
  }
});

test('both parts are of the business HQ is on', async ({ page, request }) => {
  test.setTimeout(90_000);
  const since = new Date();
  const { call, business, location } = await setup(request);
  const tag = Date.now().toString(36);
  const name = `E2E Second business ${tag}`;
  const other = await insertBusiness(location.businessId, name);
  const first = await business(location.businessId);
  const f = fieldsOf(page);
  try {
    const venue = `E2E Pier ${tag}`;
    await call('POST', '/locations', {
      businessId: other,
      name: venue,
      timezone: 'America/New_York',
    });
    await call('PUT', `/businesses/${other}/second-currency/rate`, { rateMilli: 600_000 });
    await signIn(page);
    await switchTo(page, location.name);
    await openPage(page, 'Settings', 'Taxes & currency');
    await expect(f.main).toContainText(`Applies to ${first.name}`);
    await f.rate.fill('1');
    await f.legal.fill('Of the first business');

    // Another business: its own name, its own rate, and nothing that was typed for the first one.
    await switchTo(page, venue);
    await expect(f.main).toContainText(`Applies to ${name}`);
    await expect(f.name).toHaveValue(name);
    await expect(f.legal).toHaveValue('');
    await expect(f.rate).toHaveValue('600');
    await f.legal.fill('Pier LLC');
    await f.save.click();
    await expect(f.main.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    await f.rate.fill('601');
    await f.saveRate.click();
    await expect(f.history.nth(1)).toContainText('601');
    expect((await business(other)).legalName).toBe('Pier LLC');
    expect(await business(first.id)).toEqual(first);
    const rates = await call('GET', `/businesses/${first.id}/second-currency`);
    expect(rates.history.filter((h: { at: string }) => new Date(h.at) >= since)).toEqual([]);
    await switchTo(page, location.name);
  } finally {
    await purgeRates(other, since);
    await purgeBusiness(other, name);
  }
});
