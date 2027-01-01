import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { e2eMenu } from './menu';

// The till without a Relay: items found by name and added 12 at a time, the bill printed before payment, and what every
// busy table on the floor owes. `relay-offline.spec.ts` does the same on a Relay, and offline.

const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;
const DEVICE = { 'x-device-token': process.env.SEED_TERMINAL_TOKEN ?? 'dev-terminal-token' };
const KDS = { 'x-device-token': process.env.SEED_KDS_TOKEN ?? 'dev-kds-token' };
const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};

/** Pictures for docs/design/13 phase 10: only when SIDEBAR_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SIDEBAR_SHOTS;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

// A tablet held sideways.
test.use({ viewport: { width: 1194, height: 834 }, actionTimeout: 15_000 });

test('search, 12 at once, the bill before payment, and totals on the floor', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const login = await (await request.post(`${API}/auth/login`, { data: OWNER })).json();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const send = async (url: string, data: object) => {
    const res = await request.post(`${API}${url}`, { headers: owner, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const read = async (url: string) =>
    (await request.get(`${API}${url}`, { headers: owner })).json();
  const { locationId } = await (
    await request.get(`${API}/terminal/device`, { headers: DEVICE })
  ).json();
  const items = await e2eMenu(request, API, owner, locationId);
  const run = Date.now().toString(36).slice(-3);
  const area = `E2E fast ${run}`;
  const tables: { id: string; name: string }[] = [];
  const orders: string[] = [];
  const table = async (n: number | string, seats: number, posX: number, posY: number) => {
    const t = await send(`/locations/${locationId}/tables`, {
      name: `${run}${n}`,
      area,
      seats,
      posX,
      posY,
    });
    tables.push(t);
    return t as { id: string; name: string };
  };
  /** Somebody else's table, with `quantity` lasagnes on it. */
  const busy = async (tableId: string, covers: number, quantity: number, sent = true) => {
    const o = await send('/orders', { locationId, type: 'dine_in', tableId, covers });
    orders.push(o.id);
    await send(`/orders/${o.id}/lines`, { menuItemId: items.lasagne.id, quantity });
    if (sent) await send(`/orders/${o.id}/send`, {});
  };

  try {
    const mine = await table(1, 2, 12, 12);
    const small = await table(' Patio', 2, 32, 12);
    const square = await table(3, 4, 54, 12);
    const wide = await table(4, 8, 80, 12);
    await table(5, 2, 12, 50);
    await busy(small.id, 2, 99); // $2,047.94: a long amount on the smallest table
    await busy(square.id, 4, 3, false);
    await busy(wide.id, 8, 12);

    // The small table has been sitting for two hours: the longest line of the three there.
    await page.route(`**/locations/${locationId}/floor`, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const t of body.tables ?? [])
        if (t.id === small.id && t.order)
          t.order.openedAt = new Date(Date.now() - 124 * 60_000).toISOString();
      await route.fulfill({ response: res, json: body });
    });
    await page.addInitScript(() => {
      window.print = () => document.body.setAttribute('data-printed', 'yes');
    });
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: area }).click();
    await page.getByRole('button', { name: `Table ${mine.name}, free` }).click();
    await page.getByRole('button', { name: `Open table ${mine.name}` }).click();
    await page.getByRole('button', { name: '2', exact: true }).click();

    // ── Found by name, whatever category is open, and twelve of them ─────────
    const order = page.getByRole('complementary', { name: 'Order' });
    const search = page.getByRole('searchbox', { name: 'Find an item' });
    const pad = page.getByRole('group', { name: 'Quantity pad' });
    const quantity = pad.getByRole('status');
    const press = async (digits: string) => {
      for (const d of digits) await pad.getByRole('button', { name: d, exact: true }).click();
    };
    const tile = (key: keyof typeof items) =>
      page
        .getByRole('region', { name: 'Menu' })
        .getByRole('button', { name: new RegExp(`^${items[key].name}`) });
    await expect(tile('lasagne')).toHaveCount(0); // another category is open
    await expect(quantity).toHaveText('1×');
    await search.fill('LASAGNE e2e');
    await expect(tile('lasagne')).toBeVisible();
    await expect(tile('tiramisu')).toHaveCount(0);
    // The menu's categories, not the two tabs of the top bar.
    const categories = page.getByRole('tablist', { name: 'Menu categories' });
    await expect(categories.getByRole('tab', { selected: true })).toHaveCount(0);
    await press('123'); // 123 is too many: it stays 12
    await expect(quantity).toHaveText('12×');
    await shot(page, 'order-search');
    await tile('lasagne').click();
    await expect(
      order.getByRole('button', { name: new RegExp(`^12× ${items.lasagne.name}`) }),
    ).toBeVisible();
    await expect(quantity).toHaveText('1×');

    // An item with options opens them with the quantity filled in.
    await search.fill('cacio');
    await press('3');
    await tile('cacio').click();
    const options = page.getByRole('dialog', { name: items.cacio.name });
    await expect(options.getByRole('group', { name: 'Quantity' })).toContainText('3');
    await options.getByRole('button', { name: /^Regular/ }).click();
    await shot(page, 'options-quantity');
    await options.getByRole('button', { name: 'Add to order · $54.00' }).click();
    await expect(
      order.getByRole('button', { name: new RegExp(`^3× ${items.cacio.name}`) }),
    ).toBeVisible();
    await expect(quantity).toHaveText('1×');
    await search.fill('no such thing');
    await expect(page.getByText('No item with that name.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear the search' }).click();
    await expect(categories.getByRole('tab', { selected: true })).toHaveCount(1);

    // ── The bill before payment ──────────────────────────────────────────────
    const printBill = order.getByRole('button', { name: 'Print bill' });
    await expect(printBill).toBeDisabled(); // not everything is sent
    await order.getByRole('button', { name: /^Send to kitchen/ }).click();
    await expect(printBill).toBeEnabled();
    await expect(order.getByRole('status')).toHaveText('Sent 2 items to the kitchen');
    await shot(page, 'order-print-bill');
    // Smaller tablets: nothing beside the screen, and every key of the pad on it.
    for (const [width, height] of [
      [1024, 768],
      [768, 1024],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(pad.getByRole('button', { name: '0', exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(printBill).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await shot(page, `order-${width}`);
    }
    await page.setViewportSize({ width: 1194, height: 834 });
    const floor = await read(`/locations/${locationId}/floor`);
    const { id, totalMinor } = floor.tables.find((t: { id: string }) => t.id === mine.id).order;
    orders.push(id);
    const total = `$${(totalMinor / 100).toFixed(2)}`;
    await printBill.click();
    const bill = page.getByRole('article', { name: 'Bill' });
    await expect(bill).toContainText('NOT PAID');
    await expect(bill).toContainText(`Balance due${total}`);
    expect((await read(`/orders/${id}`)).billRequestedAt).toBeNull(); // looking asks for nothing
    await shot(page, 'bill');
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-printed', 'yes');
    await page.emulateMedia({ media: 'print' });
    await expect(bill.getByText('NOT PAID')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Bill', exact: true })).toBeHidden();
    await shot(page, 'bill-printed');
    await page.emulateMedia({ media: null });
    await page.getByRole('button', { name: 'Bill', exact: true }).click();
    await expect(page.getByRole('heading', { name: `Table ${mine.name}` })).toBeVisible();
    await expect(order.getByText('Bill requested')).toBeVisible();

    // ── The floor ────────────────────────────────────────────────────────────
    await page.getByRole('button', { name: 'Floor' }).click();
    const plan = page.getByRole('region', { name: 'Floor plan' });
    const on = (name: string) => plan.getByRole('button', { name: new RegExp(`^Table ${name},`) });
    await expect(on(mine.name)).toHaveAccessibleName(
      new RegExp(`open order \\d+, \\${total}, 2 guests, \\d minutes?, bill requested$`),
    );
    await expect(on(small.name)).toContainText(/\$2,047\.94\s*124mOver 90 min$/);
    await expect(on(square.name)).toContainText('$62.06');
    // The guests are in My tables and in the spoken name; the table has the total, the minutes and its state.
    await expect(on(wide.name)).toContainText(/\$[\d,.]+\s*\dm(Seated|Ordered)$/);
    await expect(on(wide.name)).toHaveAccessibleName(/8 guests/);
    await shot(page, 'floor-totals');
    // Readable on a small table: every word inside its rounded shape, none of them tiny or cut off.
    for (const t of [mine, small]) {
      const words = await on(t.name).evaluate((el) => {
        const box = el.getBoundingClientRect();
        const round = Math.min(
          parseFloat(getComputedStyle(el).borderTopLeftRadius),
          box.width / 2,
          box.height / 2,
        );
        /** Inside the shape: past a round corner when it is within the corner's own square. */
        const inside = (x: number, y: number) => {
          const dx = Math.max(box.left + round - x, x - (box.right - round), 0);
          const dy = Math.max(box.top + round - y, y - (box.bottom - round), 0);
          return x >= box.left && x <= box.right && Math.hypot(dx, dy) <= round;
        };
        return [...el.querySelectorAll('span')]
          .filter((s) => s.children.length === 0 && s.textContent && !s.closest('[data-mark]'))
          .map((line) => {
            const range = document.createRange();
            range.selectNodeContents(line);
            const text = range.getBoundingClientRect();
            const size = parseFloat(getComputedStyle(line).fontSize);
            // The letters themselves, not the empty space of the line above and below them.
            const middle = text.y + text.height / 2;
            return {
              text: line.textContent,
              inside: [text.left, text.right].every((x) =>
                [middle - size / 2, middle + size / 2].every((y) => inside(x, y)),
              ),
              size,
              cut: line.scrollWidth > line.clientWidth + 1,
            };
          });
      });
      expect(words).toHaveLength(4); // name, total, minutes, state
      for (const [n, word] of words.entries()) {
        expect(word, word.text ?? '').toMatchObject({ inside: true, cut: false });
        expect(word.size).toBeGreaterThanOrEqual(n < 2 ? 13 : 12);
      }
    }

    // ── Paid: the receipt is an ordinary one ─────────────────────────────────
    await on(mine.name).click();
    await order.getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('button', { name: /^Card/ }).click();
    await page.getByRole('button', { name: /^(Complete|Card approved)/ }).click();
    await page.getByRole('button', { name: 'Receipt' }).click();
    const receipt = page.getByRole('article', { name: 'Receipt' });
    await expect(receipt).toContainText(`Paid in full${total}`);
    await expect(receipt).not.toContainText('NOT PAID');
    await shot(page, 'receipt-paid');
  } finally {
    for (const id of orders) {
      const o = await read(`/orders/${id}`);
      if (o.status !== 'open') continue;
      for (const l of o.lines)
        await request.delete(`${API}/orders/${id}/lines/${l.id}?reason=e2e`, { headers: owner });
      await request.post(`${API}/orders/${id}/cancel`, { headers: owner, data: {} });
    }
    for (const t of tables)
      await request.patch(`${API}/tables/${t.id}`, { headers: owner, data: { isActive: false } });
    const board = await (await request.get(`${API}/kds/board`, { headers: KDS })).json();
    for (const t of board.tickets.filter((x: { orderId: string }) => orders.includes(x.orderId)))
      await request.post(`${API}/kds/tickets/${t.id}/bump`, { headers: KDS });
  }
});
