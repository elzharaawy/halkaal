import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { openPage } from './nav';
import { purgeCatalogue, purgeLocations } from './purge';

// HQ > Finance > Fixed assets: a dishwasher on a supplier's bill joins the register without posting again, one that cost the
// same is asked about first, then an asset is edited, sold, taken back and undone. All of it at a location of its own.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures to look at: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
};
const dollars = (minor: number) =>
  `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

test.use({ actionTimeout: 15_000 });

test('register equipment from a bill, buy, sell and undo', async ({ page, request }) => {
  test.setTimeout(120_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const read = async (url: string) => (await request.get(`${API}${url}`, { headers })).json();
  const send = async (url: string, data: object) => {
    const res = await request.post(`${API}${url}`, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const { locations } = await read('/locations');
  const { businessId } = locations[0];
  const tag = Date.now().toString(36);
  const venue = `E2E Assets ${tag}`;
  const supplier = `E2E Kitchen Direct ${tag}`;
  const { id: locationId } = await send('/locations', {
    businessId,
    name: venue,
    timezone: 'America/New_York',
  });
  try {
    const { id: supplierId } = await send(`/businesses/${businessId}/suppliers`, {
      name: supplier,
      paymentTermsDays: 30,
    });
    const register = () => read(`/businesses/${businessId}/fixed-assets?locationId=${locationId}`);
    // The venue's own day: the register's `today` is that of the venue furthest ahead, which may be a month further.
    const { places } = await register();
    const { today } = places.find((p: { id: string }) => p.id === locationId);
    const [y, m] = today.split('-').map(Number) as [number, number];
    const billDate = new Date(Date.UTC(y, m - 2, 10)).toISOString().slice(0, 10);
    // Last month has ended; this one too when the test runs on its last day.
    const monthEnds = today === new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const posted = monthEnds ? 2 : 1;

    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    const main = page.getByRole('main');

    // The bill form has equipment apart from the expenses, and starts with an expense.
    await page.goto('/purchasing/bills/new');
    const account = main.getByLabel('Account');
    await expect(account.locator('option:checked')).not.toContainText('Equipment');
    await expect(account.locator('optgroup[label="Equipment"] option')).toHaveCount(1);
    const { accounts } = await read(`/locations/${locationId}/bill-accounts`);
    const equipment = accounts.find((a: { equipment?: boolean }) => a.equipment);
    const supplies = accounts.find((a: { code: string }) => a.code === '6300');
    const line = (description: string, accountId: string, unitPriceMinor: number) => ({
      description,
      accountId,
      qtyMilli: 1_000,
      unitPriceMinor,
      taxRatePpm: 0,
    });
    const bill = await send(`/locations/${locationId}/supplier-bills`, {
      supplierId,
      invoiceNumber: `KD-${tag}`,
      billDate,
      invoiceTotalMinor: 224_899,
      lines: [
        line('Dishwasher', equipment.id, 220_000),
        line('Gloves, box of 100', supplies.id, 4_899),
      ],
    });

    // From the bill to the register: nothing is posted but its months.
    await page.goto(`/purchasing/bills/${bill.id}`);
    await expect(main).toContainText('posts nothing more: only its months');
    await shot(page, 'supplier-bill-asset');
    await main.getByRole('link', { name: 'Add it to the fixed assets' }).click();
    await expect(page.getByRole('heading', { name: 'Add an asset' })).toBeVisible();
    await expect(main.getByRole('radio', { name: /^It is on account \d+ already/ })).toBeChecked();
    await expect(main.getByLabel('Name')).toHaveValue('Dishwasher');
    await expect(main.getByLabel('Cost')).toHaveValue('2200.00');
    await expect(main.getByLabel('Venue')).toContainText(venue);
    await main.getByLabel('Months it is used').fill('40');
    const preview = main.getByRole('region', { name: 'What this posts' });
    await expect(preview.getByRole('row').filter({ hasText: '$55.00' })).toHaveCount(posted + 1);
    await expect(preview).not.toContainText('$2,200.00');
    await shot(page, 'fixed-asset-add-booked');
    await main.getByRole('button', { name: 'Add the asset' }).click();
    await expect(page.getByRole('heading', { name: 'Dishwasher' })).toBeVisible();
    await expect(main.getByRole('region', { name: 'What it posted' })).toContainText('−$55.00');
    const dishwasher = 220_000 - posted * 5_500;
    await expect(main).toContainText(dollars(dishwasher));

    // Another that cost the same: the books are looked at first.
    await openPage(page, 'Finance', 'Fixed assets');
    await main.getByRole('link', { name: 'Add an asset…' }).click();
    await main.getByRole('radio', { name: /paid from the bank/ }).check({ force: true });
    await main.getByLabel('Name').fill('Espresso machine');
    await main.getByLabel('Venue').selectOption({ label: venue });
    await main.getByLabel('Cost').fill('2,200');
    await main.getByLabel('Value at the end').fill('100');
    await main.getByLabel('Months it is used').fill('60');
    await expect(preview.getByRole('row').filter({ hasText: '$2,200.00' })).toHaveCount(1);
    await shot(page, 'fixed-asset-add');
    await main.getByRole('button', { name: 'Add the asset' }).click();
    const asked = main.getByRole('alert', { name: 'Is it this one?' });
    await expect(asked).toContainText('Dishwasher');
    await shot(page, 'fixed-asset-maybe');
    expect((await register()).rows).toHaveLength(1);
    await asked.getByRole('button', { name: 'No, it is another one: add it' }).click();
    await expect(page.getByRole('heading', { name: 'Espresso machine' })).toBeVisible();
    const left = 220_000 - (monthEnds ? 3_500 : 0);

    // Its words can change, and who did it stays.
    await main.getByRole('button', { name: 'Edit…' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit the asset' });
    await edit.getByLabel('Note').fill('Serial LM-4471');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(main.getByRole('region', { name: 'Who did what' })).toContainText(
      'Note: none → Serial LM-4471',
    );
    await shot(page, 'fixed-asset');

    // Sold for less than is left, then taken back.
    await main.getByRole('button', { name: 'Sold or scrapped…' }).click();
    const sell = page.getByRole('dialog', { name: 'Sold or scrapped' });
    await sell.getByLabel('Paid into the bank').fill('2,000');
    await sell.getByLabel('Why').fill('E2E bigger machine');
    const loss = dollars(left - 200_000);
    await expect(sell.getByLabel('What it does')).toContainText(loss);
    await shot(page, 'fixed-asset-sell');
    await sell.getByRole('button', { name: 'Record it as sold' }).click();
    await expect(sell).toBeHidden();
    await expect(main.getByRole('status')).toContainText(`Loss of ${loss}`);
    await shot(page, 'fixed-asset-sold');
    await main.getByRole('button', { name: 'Undo the sale' }).click();
    const back = page.getByRole('dialog', { name: 'Undo the sale' });
    await back.getByLabel('Reason').fill('E2E it came back');
    await back.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(back).toBeHidden();
    await expect(main.getByRole('button', { name: 'Sold or scrapped…' })).toBeVisible();

    // The register of the venue, and of the business beside its accounts.
    await page.goto(`/finance/assets?location=${locationId}`);
    const assets = main.getByRole('region', { name: 'Assets' });
    await expect(assets.getByRole('row', { name: /^2 assets/ })).toContainText(
      dollars(dishwasher + left),
    );
    await main.getByLabel('Venue').selectOption('all');
    await expect(main.getByRole('status').filter({ hasText: 'less' })).toContainText('equal');
    await shot(page, 'fixed-assets');
    const csv = await page.request.get(`/finance/export/assets?location=${locationId}&format=csv`);
    expect(await csv.text()).toContain('Espresso machine,Equipment');

    // Entered by mistake: undone, kept in the list of what is gone.
    await assets
      .getByRole('row')
      .filter({ hasText: venue })
      .getByRole('link', { name: 'Espresso machine' })
      .click();
    await main.getByRole('button', { name: 'Undo this asset' }).click();
    const undo = page.getByRole('dialog', { name: 'Undo this asset' });
    await undo.getByLabel('Reason').fill('E2E entered twice');
    await undo.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(undo).toBeHidden();
    await expect(main.getByRole('status')).toContainText('E2E entered twice');
    await expect(main.getByRole('button', { name: 'Edit…' })).toHaveCount(0);
    await page.goto(`/finance/assets?location=${locationId}`);
    await expect(assets.getByRole('row', { name: /^1 asset/ })).toContainText(dollars(dishwasher));
    await main.getByText('Sold, scrapped and undone (1)').click();
    await expect(main.getByRole('table', { name: 'Sold, scrapped and undone' })).toContainText(
      'Undone',
    );

    // The bill of the dishwasher cannot be credited from under it.
    const [first] = (await read(`/supplier-bills/${bill.id}`)).bill.lines;
    const credit = await request.post(`${API}/supplier-bills/${bill.id}/credits`, {
      headers,
      data: { billLineId: first.id, amountMinor: 1_000, reason: 'E2E' },
    });
    expect(credit.status()).toBe(409);
    expect((await credit.json()).error.code).toBe('ASSET_REGISTERED');
  } finally {
    await purgeLocations([locationId]);
    await purgeCatalogue({ suppliers: [supplier] });
  }
});
