// Phase 8 boards: the HQ shell and pieces of the earlier boards, plus an editable bill line. Same tokens.
export * from '../../09 customers and discounts/tools/lib.mjs';
import { icon } from '../../09 customers and discounts/tools/lib.mjs';

/** A small control inside a table cell. */
export const cell = (text, { w = '100%', right = false, down = false, on = false } = {}) =>
  `<span class="num" style="display:flex;align-items:center;justify-content:${right ? 'flex-end' : 'space-between'};gap:6px;height:36px;width:${w};padding:0 10px;border:1px solid ${on ? 'var(--primary)' : 'var(--border)'};border-radius:8px;background:var(--surface)"><span style="overflow:hidden;text-overflow:ellipsis">${text}</span>${down ? icon('down', 14, 'var(--text-muted)') : ''}</span>`;

/** An account as text: its number, then its name; a link for people who may open the books. */
export const account = (code, name, link = true) =>
  link ? `<a class="num">${code} ${name}</a>` : `<span class="num">${code} ${name}</span>`;
