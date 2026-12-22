import { expect, test } from '@playwright/test';

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const STOREFRONT = `http://localhost:${process.env.E2E_STOREFRONT_PORT ?? 4174}`;
const SLUG = 'nonnas-camden-e2e';

// Phase 7 slice 3: set up the demo location's storefront in HQ, publish it, see the guest page with its menu and
// security headers, unpublish it again (it is left unpublished).
test('storefront: set up, publish, the guest page with its menu and headers, unpublish', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();

  await page.goto('/locations');
  await page
    .getByRole('row', { name: /Camden High St/ })
    .first()
    .getByRole('link', { name: 'Storefront' })
    .click();
  await expect(page.getByRole('heading', { name: /Storefront: Camden High St/ })).toBeVisible();

  await page.getByLabel('Web address').fill(SLUG);
  await page.getByLabel('Name shown').fill("Nonna's Kitchen");
  await page.getByLabel('About').fill('Fresh pasta, made every morning');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

  // Two periods a day that meet at noon, every day, so the page reads "Open today" whenever the test runs.
  for (const day of [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ]) {
    await page.getByLabel(`${day} opens`).fill('00:00');
    await page.getByLabel(`${day} closes`).fill('12:00');
    if ((await page.getByLabel(`${day} 2 opens`).count()) === 0)
      await page.getByRole('button', { name: `Add hours on ${day}` }).click();
    await page.getByLabel(`${day} 2 opens`).fill('12:00');
    await page.getByLabel(`${day} 2 closes`).fill('24:00');
  }
  // A late period past midnight is marked "next day"; this one overlaps Saturday afternoon, so it is refused.
  await page.getByRole('button', { name: 'Add hours on Saturday' }).click();
  await page.getByLabel('Saturday 3 opens').fill('20:00');
  await page.getByLabel('Saturday 3 closes').fill('03:00');
  await expect(
    page.getByRole('row').filter({ has: page.getByLabel('Saturday 3 closes') }),
  ).toContainText('next day');
  await page.getByRole('button', { name: 'Save hours' }).click();
  await expect(
    page.getByText('Saturday 12:00 – 24:00 overlaps Saturday 20:00 – 03:00'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Remove Saturday 3 hours' }).click();
  await expect(page.getByLabel('Saturday 3 opens')).toHaveCount(0);
  const savedHours = page.waitForResponse((r) => r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save hours' }).click();
  await savedHours;
  await page.reload();
  await expect(page.getByLabel('Sunday 2 closes')).toHaveValue('24:00');
  await expect(page.getByLabel('Monday opens')).toHaveValue('00:00');

  const publish = page.getByRole('button', { name: 'Publish' });
  if (await publish.isVisible()) await publish.click();
  await expect(page.getByText(`Published at ${STOREFRONT}/${SLUG}`)).toBeVisible();

  // The guest page: its own site, the menu by category, no HQ data, strict headers.
  const csp: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) csp.push(m.text());
  });
  const res = await page.goto(`${STOREFRONT}/${SLUG}`);
  expect(res?.status()).toBe(200);
  const h = res!.headers();
  expect(h['content-security-policy']).toMatch(/script-src 'self' 'nonce-[^']+'(;|$)/);
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(h['cache-control']).toBe('public, max-age=60');
  await expect(page.getByRole('heading', { level: 1, name: "Nonna's Kitchen" })).toBeVisible();
  await expect(page.getByTestId('today')).toHaveText('Open today 00:00 – 12:00, 12:00 – 24:00');
  await expect(page.getByText('Fresh pasta, made every morning')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Menu categories' })).toBeVisible();
  await expect(page.getByTestId('menu-item').first()).toBeVisible();
  await expect(page.getByText('Prices are before tax; tax is added at checkout.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('owner@harbour.test');
  expect(csp).toEqual([]);

  // Slice 4: the basket. An item into it through its dialog, priced by the server with tax; it stays after a reload.
  await page.getByTestId('menu-item').first().getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'One more' }).click();
  await dialog.getByRole('button', { name: /^Add to order/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('basket-line')).toHaveCount(1);
  await expect(page.getByTestId('basket-line')).toContainText('2 ×');
  await expect(page.getByTestId('tax')).toHaveText(/^\$\d+\.\d{2}$/);
  await expect(page.getByTestId('total')).toHaveText(/^\$\d+\.\d{2}$/);
  await expect(page.getByRole('combobox')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Checkout' })).toBeDisabled();
  await page.reload();
  await expect(page.getByTestId('basket-line')).toHaveCount(1);
  await page.getByRole('button', { name: /^One fewer/ }).click();
  await page.getByRole('button', { name: /^One fewer/ }).click();
  await expect(page.getByTestId('basket-line')).toHaveCount(0);
  await expect(page.getByText('Choose something from the menu.')).toBeVisible();
  expect(csp).toEqual([]);

  // Unpublished again: the guest page is gone, like an unknown address.
  await page.goto('/locations');
  await page
    .getByRole('row', { name: /Camden High St/ })
    .first()
    .getByRole('link', { name: 'Storefront' })
    .click();
  await page.getByRole('button', { name: 'Unpublish' }).click();
  await expect(page.getByText(/Not published/)).toBeVisible();
  // Browsers may keep the published page for its 60 s (Cache-Control); a new URL asks the site again.
  const gone = await page.goto(`${STOREFRONT}/${SLUG}?after=unpublish`);
  expect(gone?.status()).toBe(404);
  expect(gone!.headers()['cache-control']).toBe('no-store');
  await expect(
    page.getByRole('heading', { name: 'We couldn’t find that restaurant' }),
  ).toBeVisible();
  const unknown = await page.goto(`${STOREFRONT}/no-such-restaurant`);
  expect(unknown?.status()).toBe(404);
});
