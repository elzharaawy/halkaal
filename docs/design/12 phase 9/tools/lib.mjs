// Phase 9 boards: the HQ shell and pieces of the earlier boards. Same tokens.
export * from '../../11 phase 8/tools/lib.mjs';
import { btn } from '../../11 phase 8/tools/lib.mjs';

export const card = (title, sub, body, side = '') =>
  `<div class="card" style="overflow:hidden"><div class="pad row" style="padding-bottom:10px;justify-content:space-between;align-items:flex-start"><div><div class="h2">${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${side}</div>${body}</div>`;
export const link = (t) => `<a style="color:var(--primary)">${t}</a>`;
export const bold = (cells) => cells.map((c) => (c === '' ? '' : `<b>${c}</b>`));
export const muted = (t) => `<span class="muted">${t}</span>`;
export const files = `${btn('Print')}${btn('Export')}`;
