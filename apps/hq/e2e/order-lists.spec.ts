import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { e2eMenu } from './menu';
import { openPage } from './nav';
import { purgeLocations, purgeRecipes } from './purge';

// HQ > Orders, Order audit, Transfers and Recipe changes, and the reports by section, modifier, supplier and missing
// cost, at locations of the test's own that are removed again.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};
const main = (page: Page) => page.getByRole('main');
const choose = async (page: Page, name: string) => {
  await main(page).getByRole('combobox', { name: 'Location' }).selectOption({ label: name });
  await expect(page).toHaveURL(/location=/);
};
async function csvOf(page: Page) {
  const download = page.waitForEvent('download');
  await main(page).getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menuitem', { name: 'CSV', exact: true }).click();
  return readFile(await (await download).path(), 'utf8');
}

test('orders, the audit inbox, transfers, recipe changes and their reports', async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = async (method: 'get' | 'post' | 'put', url: string, data?: object) => {
    const r = await request[method](`${API}${url}`, { headers, ...(data ? { data } : {}) });
    expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const run = Date.now().toString(36);
  const [here, there] = [`E2E North ${run}`, `E2E South ${run}`];
  const note = `E2E recipe ${run}`;
  const { businessId } = (await call('get', '/locations')).locations[0];
  const made: string[] = [];
  try {
    for (const name of [here, there])
      made.push(
        (await call('post', '/locations', { businessId, name, timezone: 'America/New_York' })).id,
      );
    const [north, south] = made as [string, string];

    // Stock: some of one item at each, sent on, and a delivery of it.
    const { suppliers } = await call('get', `/businesses/${businessId}/suppliers`);
    const seller = suppliers.find((s: { items: unknown[] }) => s.items.length > 0);
    const sold = seller.items[0] as { stockItemId: string; unitId: string };
    const { items: stock } = await call('get', `/businesses/${businessId}/stock-items`);
    const item = stock.find((i: { id: string }) => i.id === sold.stockItemId);
    for (const at of made) {
      const count = await call('post', `/locations/${at}/stock-counts`, { kind: 'first' });
      await call('put', `/stock-counts/${count.id}/lines`, {
        lines: stock
          .filter((i: { isActive: boolean }) => i.isActive)
          .map((i: { id: string }) => ({
            stockItemId: i.id,
            countedMilli: i.id === item.id ? 10_000_000 : 0,
            valueMinor: i.id === item.id ? 5_000 : null,
          })),
      });
      await call('post', `/stock-counts/${count.id}/post`);
    }
    await call('post', `/locations/${north}/stock-transfers`, {
      toLocationId: south,
      stockItemId: item.id,
      qtyMilli: 2_000_000,
      note: 'E2E short on Friday',
    });
    const po = await call('post', `/locations/${north}/purchase-orders`, {
      supplierId: seller.id,
      lines: [
        { stockItemId: item.id, unitId: sold.unitId, orderedMilli: 2_000, unitPriceMinor: 1_500 },
      ],
    });
    await call('post', `/purchase-orders/${po.id}/send`);
    await call('post', `/purchase-orders/${po.id}/receive`, {
      lines: [{ poLineId: po.lines[0].id, receivedMilli: 2_000, unitPriceMinor: 1_500 }],
      extraMinor: 200,
    });

    // Two versions of a dish's recipe.
    const dishes = await e2eMenu(request, API, headers, north);
    for (const qtyMilli of [100_000, 120_000])
      await call('post', `/businesses/${businessId}/recipes`, {
        target: { kind: 'menu_item', id: dishes.lasagne.id },
        yieldMilli: 1_000,
        lines: [{ stockItemId: item.id, qtyMilli }],
        note,
      });

    // A bill on the terrace with a modifier, a void and a refund; and one still open.
    const table = await call('post', `/locations/${north}/tables`, {
      name: 'T1',
      area: 'E2E terrace',
      seats: 4,
    });
    const { groups } = await call('get', `/businesses/${businessId}/menu`).then((m) => ({
      groups: m.modifierGroups as { name: string; options: { id: string; name: string }[] }[],
    }));
    const option = (group: string, name: string) =>
      groups.find((g) => g.name === group)!.options.find((o) => o.name === name)!.id;
    let bill = await call('post', '/orders', {
      locationId: north,
      type: 'dine_in',
      tableId: table.id,
      covers: 2,
    });
    for (const line of [
      { menuItemId: dishes.lasagne.id },
      { menuItemId: dishes.tiramisu.id },
      {
        menuItemId: dishes.cacio.id,
        modifierOptionIds: [option('E2E size', 'Large'), option('E2E extras', 'Extra pecorino')],
      },
    ])
      bill = await call('post', `/orders/${bill.id}/lines`, { course: 1, ...line });
    bill = (await call('post', `/orders/${bill.id}/send`, { version: bill.version })).order;
    const lineOf = (name: string) =>
      bill.lines.find((l: { name: string }) => l.name === name).id as string;
    bill = await call('post', `/orders/${bill.id}/lines/${lineOf('E2E Tiramisu')}/void`, {
      reason: 'E2E dropped',
    });
    await call('post', `/orders/${bill.id}/payments`, {
      method: 'card',
      amountMinor: bill.totalMinor,
    });
    await call('post', `/orders/${bill.id}/refunds`, {
      method: 'card',
      reason: 'E2E cold',
      lines: [{ lineId: lineOf('E2E Lasagne'), quantity: 1 }],
    });
    await call('post', '/orders', { locationId: north, type: 'takeaway', covers: 1 });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    // Orders: both, then only the refunded one, found by its table; its bill opens beside it.
    await openPage(page, 'Operations', 'Orders');
    await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
    await choose(page, here);
    const orders = page.getByRole('table', { name: 'Orders' }).getByRole('row');
    await expect(orders).toHaveCount(3);
    await shot(page, 'orders');
    await main(page).getByRole('combobox', { name: 'Status' }).selectOption('refunded');
    await expect(orders).toHaveCount(2);
    await main(page).getByRole('searchbox', { name: 'Search orders' }).fill('T1');
    await main(page).getByRole('button', { name: 'Search' }).click();
    await expect(page).toHaveURL(/q=T1/);
    await expect(orders.nth(1)).toContainText('Table T1');
    await orders
      .nth(1)
      .getByRole('link', { name: `#${bill.orderNumber}` })
      .click();
    await expect(page.getByRole('dialog')).toContainText('E2E Lasagne');
    await page.keyboard.press('Escape');

    // The inbox: a void and a refund, signed off with a note.
    await openPage(page, 'Operations', 'Order audit');
    await expect(page.getByRole('heading', { name: 'Order audit' })).toBeVisible();
    await choose(page, here);
    const inbox = page.getByRole('table', { name: 'To sign off' });
    await expect(inbox.getByRole('row')).toHaveCount(3);
    await expect(inbox).toContainText('E2E dropped');
    await expect(inbox).toContainText('E2E cold');
    await inbox.getByRole('checkbox', { name: /E2E Tiramisu/ }).check();
    await shot(page, 'order-audit');
    await page.getByLabel('Note for the sign-off').fill('E2E seen');
    await page.getByRole('button', { name: 'Sign off 1' }).click();
    await expect(inbox.getByRole('row')).toHaveCount(2);
    await inbox.getByRole('checkbox', { name: 'Choose everything on this page' }).check();
    await page.getByRole('button', { name: 'Sign off 1' }).click();
    await expect(main(page)).toContainText('Nothing waits for a sign-off.');
    await main(page).getByRole('link', { name: 'Signed off' }).click();
    const signed = page.getByRole('table', { name: 'Signed off' });
    await expect(signed.getByRole('row')).toHaveCount(3);
    await expect(signed).toContainText('E2E seen');
    await expect(signed).toContainText('Olivia Harbour');

    await openPage(page, 'Inventory', 'Transfers');
    await expect(page.getByRole('heading', { name: 'Transfers' })).toBeVisible();
    await choose(page, there);
    const transfers = page.getByRole('table', { name: 'Transfers' });
    await expect(transfers).toContainText('E2E short on Friday');
    await expect(transfers).toContainText('$10.00');
    await shot(page, 'transfers');
    await main(page).getByRole('combobox', { name: 'Direction' }).selectOption('out');
    await expect(transfers).toContainText('No transfers match these filters.');

    await openPage(page, 'Menus', 'Recipe changes');
    await expect(page.getByRole('heading', { name: 'Recipe changes' })).toBeVisible();
    const changes = page.getByRole('table', { name: 'Recipe changes' }).getByRole('row');
    await expect(changes.nth(1)).toContainText('E2E Lasagne');
    await expect(changes.nth(1)).toContainText(`${item.name} `);
    await expect(changes.nth(1)).toContainText('→');
    await shot(page, 'recipe-changes');

    // The reports, each with its file.
    await openPage(page, 'Reports', 'Revenue by section', 'Sales');
    await expect(page.getByRole('heading', { name: 'Revenue by section' })).toBeVisible();
    await choose(page, here);
    await expect(page.getByRole('row', { name: /E2E terrace/ })).toContainText('100.0%');
    await shot(page, 'report-sections');
    expect(await csvOf(page)).toContain(`E2E terrace,${here},1,2,23.50,`);
    await main(page).getByRole('link', { name: 'Modifiers' }).click();
    await expect(page.getByRole('row', { name: /Extra pecorino/ })).toContainText('$1.50');
    await shot(page, 'report-modifiers');
    expect(await csvOf(page)).toContain('Large,E2E size,1,4.00,4.00');

    await openPage(page, 'Reports', 'Purchasing spend', 'Inventory');
    await expect(page.getByRole('heading', { name: 'Purchasing spend' })).toBeVisible();
    await choose(page, here);
    const bySupplier = page.getByRole('table', { name: 'Spend by supplier' });
    await expect(bySupplier.getByRole('row', { name: new RegExp(seller.name) })).toContainText(
      '$32.00',
    );
    await shot(page, 'report-purchasing');
    expect(await csvOf(page)).toContain(`${seller.name},1,30.00,2.00,0.00,0.00,32.00`);
    await main(page).getByRole('link', { name: 'Items without a cost' }).click();
    await expect(page.getByRole('heading', { name: 'Items without a cost' })).toBeVisible();
    await choose(page, here);
    // The lasagne has a full cost now; the tiramisu has no recipe.
    const menu = page.getByRole('table', { name: 'Menu items without a full cost' });
    await expect(menu).toContainText('E2E Tiramisu');
    await expect(menu).not.toContainText('E2E Lasagne');
    await shot(page, 'report-no-cost');
    expect(await csvOf(page)).toContain('E2E Tiramisu,E2E,10.00,No recipe,');
  } finally {
    await purgeLocations(made);
    await purgeRecipes(note);
  }
});
