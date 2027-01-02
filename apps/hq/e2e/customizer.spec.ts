import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lookCookie, DEFAULT_LOOK, type Look } from '../app/lib/look';
import { purgeRota } from './purge';

/** The Template Customizer (docs/design/14 update design/dashboard-customizer-open): how HQ looks, for one person. */

const OWNER = {
  email: 'owner@harbour.test',
  password: process.env.SEED_OWNER_PASSWORD ?? 'tably-dev-password',
};
const API = `${process.env.API_URL ?? `http://localhost:${process.env.E2E_API_PORT ?? 4000}`}/api/v1`;
// Pictures of the built screens are only taken when asked for: SIDEBAR_SHOTS=<folder>.
const SHOTS = process.env.SIDEBAR_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  // Colours fade in after a change.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
  );
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

async function signIn(page: Page, to = '/') {
  await page.goto(`/login?next=${encodeURIComponent(to)}`);
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner')).toBeVisible();
}
/** Sets the look as a saved cookie, as a later visit would find it. */
async function wear(page: Page, look: Partial<Look>) {
  const [name, value] = lookCookie({ ...DEFAULT_LOOK, ...look }, false)
    .split(';')[0]!
    .split('=') as [string, string];
  await page.context().addCookies([{ name, value, url: new URL(page.url()).origin }]);
}
async function openCustomizer(page: Page) {
  await page.getByRole('button', { name: 'Template Customizer' }).click();
  const drawer = page.getByRole('dialog', { name: 'Template Customizer' });
  await expect(drawer).toBeVisible();
  return drawer;
}
const choose = (drawer: Locator, group: string, option: string) =>
  drawer
    .getByRole('radiogroup', { name: group, exact: true })
    .getByRole('radio', { name: option, exact: true })
    .click();
/** A computed colour or size, once any fade is over. */
const css = (l: Locator, property: string) => async () =>
  l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
const html = (page: Page) => page.locator('html');
// Behind the open drawer the page is there to be seen, but hidden from screen readers.
const behind = { includeHidden: true };
const sidebarOf = (page: Page) => page.getByRole('complementary', { name: 'Sidebar', ...behind });
const withoutFades = (page: Page) => page.addStyleTag({ content: '*{transition:none!important}' });

/** The WCAG contrast of every text on the page with what is behind it, below 4.5. Statuses are the design's own. */
async function paleText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255] as const;
    };
    const light = (c: readonly number[]) => {
      const [r, g, b] = c
        .slice(0, 3)
        .map((v) => v / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const over = (top: readonly number[], under: readonly number[]) =>
      [0, 1, 2].map((i) => top[i]! * top[3]! + under[i]! * (1 - top[3]!));
    const behind = (el: Element | null): number[] => {
      if (!el) return [255, 255, 255];
      const own = rgba(getComputedStyle(el).backgroundColor);
      return own[3] === 1 ? own.slice(0, 3) : over(own, behind(el.parentElement));
    };
    // Set by the design (danger 3.95 and info 4.24 on their soft grounds, in the light theme), never by a look.
    const design = ['danger', 'info'].map((t) =>
      ['', '-soft']
        .map((s) =>
          rgba(getComputedStyle(document.documentElement).getPropertyValue(`--tably-${t}${s}`)),
        )
        .map((c) => c.slice(0, 3).join()),
    );
    const found = new Set<string>();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = walk.currentNode.textContent!.trim();
      const el = walk.currentNode.parentElement!;
      if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        continue;
      if (el.closest('.sr-only, script, style, option, [disabled], [data-disabled], [aria-hidden]'))
        continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const ground = behind(el);
      const color = rgba(getComputedStyle(el).color);
      if (design.some(([t, s]) => t === color.slice(0, 3).join() && s === ground.join())) continue;
      const [hi, lo] = [light(over(color, ground)), light(ground)].sort((a, b) => b - a);
      const ratio = (hi! + 0.05) / (lo! + 0.05);
      if (ratio < 4.5) found.add(`"${text.slice(0, 40)}" ${ratio.toFixed(2)}`);
    }
    return [...found];
  });
}

test.use({ viewport: { width: 1440, height: 1080 } });

test('each choice shows at once, stays after a reload, and Reset brings Tably back', async ({
  page,
}) => {
  await signIn(page, '/locations');
  await expect(page.getByRole('button', { name: 'Toggle dark mode' })).toHaveCount(0);
  const add = page.getByRole('button', { name: 'Add location', ...behind });
  const bar = page.getByRole('banner', behind);
  const main = page.getByRole('main', behind);
  const drawer = await openCustomizer(page);
  await expect(drawer.getByText('Adjust how your HQ portal looks.')).toBeVisible();
  // Nothing in it that Tably cannot do.
  await expect(drawer.getByText(/Direction|RTL|Language/)).toHaveCount(0);
  await shot(page, 'built-customizer');

  await choose(drawer, 'Theme color', 'Violet');
  await expect.poll(css(add, 'background-color')).toBe('rgb(124, 58, 237)');
  await drawer.getByRole('button', { name: 'More theme colors' }).click();
  for (const name of ['Rose', 'Indigo', 'Ocean'])
    await expect(drawer.getByRole('radio', { name, exact: true })).toBeVisible();
  await choose(drawer, 'Theme color', 'Ocean');
  await expect.poll(css(add, 'background-color')).toBe('rgb(3, 105, 161)');

  await choose(drawer, 'Sidebar', 'Dark');
  await expect.poll(css(sidebarOf(page), 'background-color')).toBe('rgb(15, 23, 42)');
  await choose(drawer, 'Sidebar', 'Custom');
  await expect.poll(css(sidebarOf(page), 'background-color')).toBe('rgb(0, 98, 255)');
  await expect(drawer.getByRole('button', { name: 'Blue · #0062FF' })).toBeVisible();
  await shot(page, 'built-customizer-custom');
  await choose(drawer, 'Sidebar color', 'Plum');
  await expect.poll(css(sidebarOf(page), 'background-color')).toBe('rgb(91, 33, 182)');

  await choose(drawer, 'Topbar', 'Dark');
  await expect.poll(css(bar, 'background-color')).toBe('rgb(15, 23, 42)');
  await choose(drawer, 'Topbar', 'Transparent');
  await expect.poll(css(bar, 'background-color')).toBe('rgb(248, 250, 252)');

  const content = () =>
    main
      .locator('table')
      .first()
      .evaluate((el) => el.clientWidth);
  const wide = await content();
  await choose(drawer, 'Layout', 'Boxed');
  await expect.poll(content).toBeLessThan(wide - 100);

  await choose(drawer, 'Sidebar style', 'Collapsed');
  await expect(sidebarOf(page)).toHaveCSS('width', '72px');
  await choose(drawer, 'Border radius', 'Sharp');
  await expect.poll(css(add, 'border-radius')).toBe('2px');
  await choose(drawer, 'Border radius', 'Rounded');
  await expect.poll(css(add, 'border-radius')).toBe('12px');

  await drawer.getByLabel('Font family').click();
  await page.getByRole('option', { name: 'DM Sans' }).click();
  await expect.poll(css(add, 'font-family')).toContain('DM Sans');
  // Our own file, not another site's.
  expect(
    await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].some((f) => f.family.includes('DM Sans') && f.status === 'loaded');
    }),
  ).toBe(true);
  await choose(drawer, 'Theme mode', 'Dark');
  await expect(html(page)).toHaveClass('dark');
  await expect(drawer.getByText(/Light is the theme’s own grey/)).toBeVisible();
  await shot(page, 'built-customizer-dark');

  await page.reload();
  await expect(html(page)).toHaveClass('dark');
  await expect(html(page)).toHaveAttribute('data-color', 'ocean');
  await expect(sidebarOf(page)).toHaveCSS('width', '72px');
  // The top bar's own button is the same switch.
  await page.getByRole('button', { name: 'Expand the sidebar' }).click();
  const again = await openCustomizer(page);
  await expect(
    again
      .getByRole('radiogroup', { name: 'Sidebar style' })
      .getByRole('radio', { name: 'Expanded' }),
  ).toBeChecked();
  await expect(again.getByRole('radio', { name: 'Ocean' })).toBeChecked();

  await again.getByRole('button', { name: 'Reset to Default' }).click();
  await expect(again.getByRole('status')).toHaveText('The default look is back.');
  await expect(html(page)).not.toHaveClass(/dark/);
  await expect(html(page)).toHaveAttribute('data-color', 'teal');
  await expect.poll(css(add, 'background-color')).toBe('rgb(15, 118, 110)');
  await expect.poll(css(add, 'border-radius')).toBe('8px');
  await expect.poll(css(add, 'font-family')).toContain('Inter');
  await expect.poll(content).toBe(wide);
});

test('the server sends the look, so no page flashes; a bad cookie is the default', async ({
  page,
}) => {
  await signIn(page, '/locations');
  await wear(page, { mode: 'dark', color: 'amber', tone: 'slate', radius: 'sharp' });
  const first = await (await page.request.get('/locations')).text();
  expect(first).toMatch(/<html[^>]*class="dark"[^>]*data-color="amber"[^>]*data-radius="sharp"/);
  expect(first).toMatch(/data-shell="slate"/);
  // Also where there is no page, or it was refused (sidebar.spec.ts has the words for that).
  for (const url of ['/no-such-page', '/finance/journal/no-such-entry'])
    expect(await (await page.request.get(url)).text(), url).toMatch(
      /<html[^>]*class="dark"[^>]*data-color="amber"/,
    );

  await page.context().addCookies([
    {
      name: 'tably_look',
      value: encodeURIComponent('mode=dark"><script>&color=url(x)&tone=blue"&font=x'),
      url: new URL(page.url()).origin,
    },
  ]);
  const bad = await (await page.request.get('/locations')).text();
  expect(bad).toMatch(
    /<html[^>]*data-color="teal"[^>]*data-radius="medium"[^>]*data-font="system"/,
  );
  expect(bad).not.toMatch(/<html[^>]*class=/);
});

test('the dark theme chosen before is carried over, once', async ({ page }) => {
  await signIn(page, '/locations');
  await page.evaluate(() => localStorage.setItem('tably-theme', 'dark'));
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/locations');
  await expect(html(page)).toHaveClass('dark');
  expect(await page.evaluate(() => localStorage.getItem('tably-theme'))).toBeNull();
  // From now on the server knows it.
  expect(await (await page.request.get('/locations')).text()).toMatch(/<html[^>]*class="dark"/);
  const drawer = await openCustomizer(page);
  await expect(drawer.getByRole('radio', { name: 'Dark', exact: true }).first()).toBeChecked();
  await choose(drawer, 'Theme mode', 'Light');
  await page.reload();
  await expect(html(page)).not.toHaveClass(/dark/);
  expect(errors).toEqual([]);
});

test('by keyboard: open, choose with the arrows, close, and the focus comes back', async ({
  page,
}) => {
  await signIn(page, '/locations');
  const button = page.getByRole('button', { name: 'Template Customizer' });
  await button.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Template Customizer' });
  await expect(drawer).toBeVisible();
  const colors = drawer.getByRole('radiogroup', { name: 'Theme color' });
  await colors.getByRole('radio', { name: 'Teal' }).focus();
  // Held for a moment, as by a finger: the choice follows the focus while the key is down.
  await page.keyboard.press('ArrowRight', { delay: 100 });
  await expect(colors.getByRole('radio', { name: 'Red' })).toBeFocused();
  await expect(html(page)).toHaveAttribute('data-color', 'red');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(button).toBeFocused();
});

test('on a phone: the menu has the sidebar’s colour, and what would do nothing is left out', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, '/locations');
  const drawer = await openCustomizer(page);
  await expect(drawer.getByText('Layout')).toBeHidden();
  await expect(drawer.getByText('Sidebar style')).toBeHidden();
  await choose(drawer, 'Sidebar', 'Custom');
  await choose(drawer, 'Sidebar color', 'Teal');
  await shot(page, 'built-customizer-phone');
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Open the menu' }).click();
  await expect
    .poll(css(page.getByRole('dialog', { name: 'Tably HQ' }), 'background-color'))
    .toBe('rgb(14, 118, 110)');
  await shot(page, 'built-custom-sidebar-phone');
});

let rotaOf: { locationId: string; since: Date } | null = null;
test.afterEach(async () => {
  if (rotaOf) await purgeRota(rotaOf.locationId, rotaOf.since);
  rotaOf = null;
});

test('in the red theme a button that deletes is outlined, a normal one is filled', async ({
  page,
}) => {
  await signIn(page);
  const login = await (await page.request.post(`${API}/auth/login`, { data: OWNER })).json();
  const { locations } = await (
    await page.request.get(`${API}/locations`, {
      headers: { authorization: `Bearer ${login.accessToken}` },
    })
  ).json();
  const venue = (locations as { id: string; name: string }[]).find(
    (l) => l.name === 'Camden High St',
  )!;
  await page.context().addCookies([
    {
      name: 'tably_location',
      // What the location switcher leaves behind (React Router's cookie: base64 of the JSON).
      value: encodeURIComponent(Buffer.from(JSON.stringify(venue.id)).toString('base64')),
      url: new URL(page.url()).origin,
    },
  ]);
  rotaOf = { locationId: venue.id, since: new Date() };

  // A shift of its own, in a week no other test plans in.
  await page.goto('/rota?week=2031-03-03');
  await page
    .getByRole('button', { name: /^Add a shift for Marco Rossi on/ })
    .first()
    .click();
  const add = page.getByRole('dialog', { name: 'Add shift' });
  await add.getByRole('button', { name: 'Add shift' }).click();
  await expect(add).toBeHidden();
  const look = async () => {
    await page.getByRole('button', { name: /^Marco Rossi 11:00–19:00 / }).click();
    const dialog = page.getByRole('dialog');
    const remove = dialog.getByRole('button', { name: 'Remove shift' });
    const save = dialog.getByRole('button', { name: 'Save shift' });
    await expect(remove).toBeVisible();
    const of = (l: Locator) =>
      l.evaluate((el) => {
        const s = getComputedStyle(el);
        return { fill: s.backgroundColor, text: s.color, line: s.boxShadow };
      });
    const seen = { remove: await of(remove), save: await of(save) };
    return seen;
  };
  const teal = await look();
  expect(teal.remove).toMatchObject({ fill: 'rgb(220, 38, 38)', text: 'rgb(255, 255, 255)' });
  expect(teal.save).toMatchObject({ fill: 'rgb(15, 118, 110)', text: 'rgb(255, 255, 255)' });

  await wear(page, { color: 'red' });
  await page.reload();
  const red = await look();
  expect(red.save).toMatchObject({ fill: 'rgb(185, 28, 28)', text: 'rgb(255, 255, 255)' });
  expect(red.remove).toMatchObject({ fill: 'rgb(255, 255, 255)', text: 'rgb(220, 38, 38)' });
  expect(red.remove.line).toContain('rgb(220, 38, 38)');
  await shot(page, 'built-red-theme-delete');
});

test('paper is white with black text in Inter, whatever the look', async ({ page }) => {
  await signIn(page);
  await wear(page, {
    mode: 'dark',
    color: 'rose',
    tone: 'plum',
    topbar: 'dark',
    layout: 'boxed',
    radius: 'rounded',
    font: 'source-serif',
  });
  await page.goto('/locations');
  const main = page.getByRole('main');
  await expect.poll(css(main, 'font-family')).toContain('Source Serif');
  await withoutFades(page);
  await page.emulateMedia({ media: 'print' });
  await expect.poll(css(html(page), 'background-color')).toBe('rgb(248, 250, 252)');
  await expect.poll(css(html(page), 'color')).toBe('rgb(15, 23, 42)');
  await expect.poll(css(main, 'font-family')).toContain('Inter');
  await expect.poll(css(main, 'padding-left')).toBe('0px');
  await expect(sidebarOf(page)).toBeHidden();
  expect(await paleText(page)).toEqual([]);
});

const LOOKS: [name: string, look: Partial<Look>][] = [
  ['light', {}],
  ['dark', { mode: 'dark' }],
  ['blue-sidebar', { tone: 'blue', color: 'red', topbar: 'dark' }],
  ['mist-sidebar', { tone: 'mist', color: 'indigo', radius: 'sharp', font: 'dm-sans' }],
  ['rose-sidebar-dark', { mode: 'dark', tone: 'rose', color: 'green', topbar: 'transparent' }],
  ['dark-sidebar', { tone: 'dark', color: 'violet', topbar: 'transparent', radius: 'rounded' }],
  ['slate-serif', { tone: 'slate', color: 'amber', font: 'source-serif', layout: 'boxed' }],
  ['plum-dark', { mode: 'dark', tone: 'plum', color: 'ocean', topbar: 'dark' }],
];
for (const [name, look] of LOOKS)
  test(`text can be read on every page of the look "${name}"`, async ({ page }) => {
    await signIn(page);
    await wear(page, look);
    for (const url of ['/', '/notifications', '/orders']) {
      await page.goto(url);
      await expect(page.getByRole('main')).toContainText(/\w/);
      // Colours fade; measure what stays.
      await withoutFades(page);
      expect(await paleText(page), url).toEqual([]);
      if (url === '/') await shot(page, `built-look-${name}`);
    }
    // The bell's panel and the customizer itself.
    await page
      .getByRole('banner')
      .getByRole('button', { name: /Notifications/ })
      .click();
    await expect(page.getByRole('dialog', { name: /Notifications/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View all notifications' })).toBeVisible();
    expect(await paleText(page), 'the bell').toEqual([]);
    await page.keyboard.press('Escape');
    await openCustomizer(page);
    expect(await paleText(page), 'the customizer').toEqual([]);
  });
