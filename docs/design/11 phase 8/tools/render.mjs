// Regenerates ../source/*.html and ../screens/*.png from boards.mjs and boards-slice-*.mjs (run from anywhere; board names draw only those):
//   node "docs/design/11 phase 8/tools/render.mjs"
// Needs Playwright's chromium: pnpm --filter @tably/hq exec playwright install chromium
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { boards as one } from './boards.mjs';
const boards = { ...one };
for (const f of readdirSync(new URL('.', import.meta.url)).filter((n) => /^boards-slice-\d+\.mjs$/.test(n)).sort())
  Object.assign(boards, (await import(`./${f}`)).boards);
const only = process.argv.slice(2);
const require = createRequire(new URL('../../../../apps/hq/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const out = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '').replaceAll('\\', '/');
mkdirSync(`${out}/source`, { recursive: true });
mkdirSync(`${out}/screens`, { recursive: true });
const browser = await chromium.launch();
for (const [name, html] of Object.entries(boards)) {
  if (only.length && !only.includes(name)) continue;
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
