import { expect, test, type Locator } from '@playwright/test';

// The terminal's floor plan at the three sizes it must fit (docs/design/15 kitchen and terminal). The floor itself is made up
// here, answer by answer: crowded areas, a long name, a bill of every state. Nothing is saved.

const TERMINAL = `http://localhost:${process.env.E2E_TERMINAL_PORT ?? 5175}/terminal/`;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
let n = 0;
const id = () => `019b2a00-0000-7000-8000-${String(++n).padStart(12, '0')}`;
const table = (
  name: string,
  area: string,
  seats: number,
  posX: number,
  posY: number,
  order = {},
) => ({
  id: id(),
  name,
  area,
  seats,
  posX,
  posY,
  isActive: true,
  order:
    Object.keys(order).length === 0
      ? null
      : {
          id: id(),
          orderNumber: n,
          covers: 2,
          totalMinor: 4464,
          openedAt: ago(12),
          openedBy: null,
          openedByName: 'Marco Rossi',
          serverMembershipId: null,
          serverName: null,
          allSent: true,
          billRequestedAt: null,
          ...order,
        },
});

/** Every state, and more tables on one spot than fit beside each other. */
const tables = [
  table('1', 'Dining room', 2, 10, 15, { allSent: false }),
  table('2', 'Dining room', 2, 30, 15, { totalMinor: 1_234_567 }),
  table('3', 'Dining room', 4, 50, 15, { billRequestedAt: ago(1) }),
  table('4', 'Dining room', 4, 70, 15, { openedAt: ago(18_105) }),
  table('5', 'Dining room', 6, 15, 55),
  table('Window seat by the door', 'Dining room', 6, 45, 55),
  table('7', 'Dining room', 12, 75, 55),
  ...Array.from({ length: 14 }, (_, i) => table(`C${i + 1}`, 'Crowded', (i % 12) + 1, 50, 50)),
  ...['Bar', 'Terrace', 'Patio', 'Garden room', 'Roof', 'Cellar', 'Private dining room'].map(
    (area, i) => table(`A${i}`, area, 4, 50, 40),
  ),
];
const rooms = [
  { area: 'Dining room', background: 'dining', description: 'Banquettes and main dining' },
  { area: 'Bar', background: 'bar', description: '' },
  // From a newer HQ: drawn plain.
  { area: 'Terrace', background: 'moon base', description: '' },
];

const boxes = (all: Locator) =>
  all.evaluateAll((els) =>
    els.map((e) => {
      const { x, y, right, bottom, width, height } = e.getBoundingClientRect();
      return { name: e.textContent!, x, y, right, bottom, width, height };
    }),
  );

for (const [width, height] of [
  [1440, 960],
  [1024, 768],
  [768, 1024],
] as const)
  test(`floor plan at ${width}x${height}: nothing overlaps, everything can be tapped`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.route(/\/locations\/[^/]+\/floor$/, async (route) => {
      const real = await route.fetch();
      await route.fulfill({
        response: real,
        json: { ...(await real.json()), tables, rooms, takeaways: [] },
      });
    });
    await page.goto(TERMINAL);
    await page.getByRole('button', { name: /Marco Rossi/ }).click();
    await page.getByRole('group', { name: 'Enter your PIN' }).focus();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    const plan = page.getByRole('region', { name: 'Floor plan' });
    const areas = page.getByRole('tablist', { name: 'Areas' });

    for (const area of ['Dining room', 'Crowded']) {
      await areas.getByRole('tab', { name: area, exact: true }).click();
      await expect(areas.getByRole('tab', { name: area, exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const buttons = plan.getByRole('button', { name: /^Table / });
      await expect(buttons).toHaveCount(tables.filter((t) => t.area === area).length);
      const all = await boxes(buttons);
      const wall = (await plan.locator('[data-room]').boundingBox())!;
      for (const [i, a] of all.entries()) {
        expect(a.width, a.name).toBeGreaterThanOrEqual(48);
        expect(a.height, a.name).toBeGreaterThanOrEqual(48);
        expect(a.x).toBeGreaterThanOrEqual(wall.x - 1);
        expect(a.right).toBeLessThanOrEqual(wall.x + wall.width + 1);
        for (const b of all.slice(i + 1))
          expect(
            a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y,
            `${a.name} and ${b.name}`,
          ).toBe(true);
      }
    }

    // The words of every state, and a total that is never cut off.
    await areas.getByRole('tab', { name: 'Dining room', exact: true }).click();
    for (const [name, words] of [
      ['1', 'Seated'],
      ['2', 'Ordered'],
      ['3', 'Bill requested'],
      ['4', 'Over 90 min'],
      ['5', 'Available'],
    ])
      await expect(plan.getByRole('button', { name: `Table ${name},` })).toContainText(words!);
    const total = plan.getByText('$12,345.67');
    await expect(total).toBeVisible();
    expect(await total.evaluate((e) => e.scrollWidth <= e.clientWidth || e.clientWidth === 0)).toBe(
      true,
    );
    await expect(plan).toContainText('ROOM 01 / 09');
    await expect(plan).toContainText('3 available tables');
    await expect(plan).toContainText('7 tables · 36 seats');

    // A background this tablet does not know is the plain room.
    await areas.getByRole('tab', { name: 'Terrace' }).click();
    await expect(plan.locator('[data-room=plain]')).toHaveAttribute('aria-hidden', 'true');

    // The page never scrolls sideways; the areas do. What can be tapped is at least 48px and in view.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    for (const b of await boxes(areas.getByRole('tab')))
      expect(b.height).toBeGreaterThanOrEqual(48);
    const side = page.getByRole('complementary', { name: 'My tables' });
    await expect(side).toContainText('4 open');
    for (const name of ['Choose a free table', 'Takeaway', 'Closed bills', 'Cash drawer']) {
      const b = (await side.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(b.height, name).toBeGreaterThanOrEqual(48);
      expect(b.y + b.height, name).toBeLessThanOrEqual(height);
    }

    // With the keyboard: the next area, then a free table and the button that opens it.
    await areas.getByRole('tab', { name: 'Terrace' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(areas.getByRole('tab', { selected: true })).toBeFocused();
    await areas.getByRole('tab', { name: 'Dining room', exact: true }).click();
    await plan.getByRole('button', { name: 'Table 5, free' }).focus();
    await page.keyboard.press('Enter');
    await expect(side.getByRole('button', { name: 'Open table 5' })).toBeEnabled();
  });
