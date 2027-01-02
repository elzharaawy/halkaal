// Customer and discount boards: the HQ shell and pieces of the finance boards, plus the terminal's order and payment
// screens as they are today (../../03 launch screens). Same tokens.
export * from '../../05 finance/tools/lib.mjs';
import { icon, page } from '../../05 finance/tools/lib.mjs';

/** The terminal, 1194x834: top bar, then `body`; `over` is a dialog above it. */
export function terminal({ title, crumb = 'Ordering', body, over = '', who = 'Marco R.' }) {
  const initials = who.split(' ').map((w) => w[0]).join('');
  return page(
    title,
    `<div class="board" style="width:1194px;height:834px;flex-direction:column">
<div class="top" style="height:72px;padding:0 20px;gap:16px"><span style="width:36px;height:36px;border-radius:8px;background:var(--primary);color:var(--on-primary);display:flex;align-items:center;justify-content:center;font-weight:700">T</span><div><div class="small muted">Nonna's Kitchen</div><div class="semi">Camden High St</div></div><div class="muted grow" style="font-size:16px">${crumb}</div><span class="chip" style="height:40px">${icon('cloud', 16)}Online</span><span class="row" style="height:48px;padding:0 16px 0 6px;border:1px solid var(--border);border-radius:999px;gap:8px"><span class="avatar" style="background:var(--primary-soft);color:var(--primary)">${initials}</span><span class="semi">${who}</span></span></div>
<div style="flex:1;min-height:0;display:flex;position:relative">${body}${over}</div></div>`,
  );
}

const line = ({ qty = 1, name, price, was, note = '' }) =>
  `<div style="display:flex;gap:16px;padding:12px 16px;border-bottom:1px solid var(--border)"><span class="semi">${qty}×</span><div class="grow"><div class="semi">${name}</div>${note ? `<div class="small" style="color:var(--primary)">${note}</div>` : ''}<span class="pill success" style="margin-top:4px">Sent</span></div><div class="num" style="text-align:right">${was ? `<div class="small muted" style="text-decoration:line-through">${was}</div>` : ''}${price}</div></div>`;

/** The order screen: the bill on the left (`lines`, `totals`), the menu on the right. */
export function order({ lines, totals, pay }) {
  const cats = ['Starters', 'Pasta', 'Mains', 'Desserts', 'Wine', 'Beer'];
  const items = [['Lasagne', '$18.00'], ['Cacio e pepe', '$16.00'], ['Carbonara', '$18.50'], ['Rigatoni', '$16.50'], ['Ravioli', '$19.00'], ['Pasta of the day', '$17.00']];
  return `<div style="width:380px;flex:none;background:var(--surface);border-right:1px solid var(--border);display:flex;flex-direction:column">
<div class="row" style="padding:14px 16px;border-bottom:1px solid var(--border)"><span class="iconbtn" style="width:44px;height:44px">${icon('back', 18)}</span><div class="grow"><div style="font-size:16px;font-weight:600">Table 12 · 2 covers</div><div class="small muted">#10482 · Marco R. · opened 12:41</div></div><span class="pill info">Open</span></div>
<div style="flex:1">${lines.map(line).join('')}</div>
<div style="padding:14px 16px;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:6px">${totals
    .map(([l, v, tone]) => `<div class="row num" style="justify-content:space-between;${tone === 'total' ? 'font-size:18px;font-weight:700;padding-top:4px' : tone === 'off' ? 'color:var(--primary);font-weight:500' : 'color:var(--text-muted)'}"><span>${l}</span><span>${v}</span></div>`)
    .join('')}</div>
<div style="padding:0 12px 12px;display:grid;grid-template-columns:1fr 1fr;gap:8px">
<span class="btn lg" style="justify-content:center;padding:0">Discount</span><span class="btn lg" style="justify-content:center;padding:0">Split</span>
<span class="btn lg" style="justify-content:center;padding:0">Send to kitchen</span><span class="btn p lg num" style="justify-content:center;padding:0">Bill ${pay}</span></div></div>
<div style="flex:1;padding:16px;display:flex;flex-direction:column;gap:14px"><div class="filter">${cats.map((c) => `<span style="height:48px;padding:0 20px;font-size:15px;${c === 'Pasta' ? 'background:var(--primary);color:var(--on-primary);border-color:var(--primary)' : ''}">${c}</span>`).join('')}</div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">${items.map(([n, p]) => `<div class="card" style="padding:12px"><div style="height:84px;border-radius:8px;background:var(--muted);display:flex;align-items:center;justify-content:center">${icon('menus', 22, 'var(--text-muted)')}</div><div class="semi" style="margin-top:10px">${n}</div><div class="muted num">${p}</div></div>`).join('')}</div></div>`;
}

/** A touch dialog over the terminal, under its top bar. */
export const sheet = ({ w = 860, head, body, footer }) =>
  `<div style="position:absolute;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:5"><div class="card" style="width:${w}px;box-shadow:0 20px 50px rgba(15,23,42,.25)"><div style="padding:20px 24px;border-bottom:1px solid var(--border)">${head}</div><div style="padding:20px 24px">${body}</div><div class="row" style="justify-content:flex-end;padding:14px 24px;border-top:1px solid var(--border)">${footer}</div></div></div>`;

/** One big choice: name, what it does, chosen or not, and whether a manager is needed. */
export const choice = ({ name, sub, on, lock }) =>
  `<div class="row" style="min-height:64px;padding:10px 16px;border-radius:10px;border:${on ? '2px solid var(--primary)' : '1px solid var(--border)'};background:${on ? 'var(--primary-soft)' : 'var(--surface)'}"><div class="grow"><div class="semi" style="font-size:15px">${name}</div><div class="small muted">${sub}</div></div>${lock ? `<span class="row small muted" style="gap:4px">${icon('lock', 14)}Manager</span>` : ''}</div>`;

export const pad = (filled) =>
  `<div class="row" style="justify-content:center;gap:16px;margin:12px 0 14px">${[0, 1, 2, 3].map((i) => `<span style="width:16px;height:16px;border-radius:50%;border:2px solid ${i < filled ? 'var(--primary)' : 'var(--border)'};background:${i < filled ? 'var(--primary)' : 'transparent'}"></span>`).join('')}</div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', '⌫'].map((k) => `<span class="btn" style="height:60px;justify-content:center;font-size:${k === 'Clear' ? 14 : 22}px;font-weight:600">${k}</span>`).join('')}</div>`;

/** Name and value rows. */
export const rows = (list) =>
  `<div style="display:flex;flex-direction:column;gap:8px">${list.map(([l, v, strong]) => `<div class="row num" style="justify-content:space-between;${strong ? 'font-weight:700;font-size:18px;padding-top:8px;border-top:1px solid var(--border)' : ''}"><span class="${strong ? '' : 'muted'}">${l}</span><span>${v}</span></div>`).join('')}</div>`;
