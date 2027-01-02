// Regenerates ../source/*.html and ../screens/*.png from boards.mjs (run from anywhere):
//   node "docs/design/09 customers and discounts/tools/render.mjs"
// Needs Playwright's chromium: pnpm --filter @tably/hq exec playwright install chromium
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { boards } from './boards.mjs';
const require = createRequire(new URL('../../../../apps/hq/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const out = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '').replaceAll('\\', '/');
mkdirSync(`${out}/source`, { recursive: true });
mkdirSync(`${out}/screens`, { recursive: true });
const browser = await chromium.launch();
for (const [name, html] of Object.entries(boards)) {
  writeFileSync(`${out}/source/${name}.html`, html);
  const [, w, h] = html.match(/class="board" style="width:(\d+)px;height:(\d+)px/);
  const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 2 });
  await page.goto(`file:///${out}/source/${name}.html`, { waitUntil: 'load' }).catch(() => {});
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/screens/${name}.png`, clip: { x: 0, y: 0, width: +w, height: +h } });
  await page.close();
  console.log(name, w, h);
}
await browser.close();
