// The phase 8 boards, slice 2 (docs/phase-8-plan.md §5): the business's own stock categories. All names and amounts are
// made up; the categories and "No category" add up to the stock value on every board: $18,420.55, 142 items.
import { btn, cell2, field, filter, hq, icon, input, pill, rows, select, table, tabs, tile } from './lib.mjs';

export const boards = {};
const TOTAL = 18420.55;
const money = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
const CATS = [
  ['Wine', 24, 5630.0],
  ['Meat and fish', 19, 5212.4],
  ['Dry goods', 31, 2975.1],
  ['Dairy', 14, 1846.25],
  ['Vegetables', 22, 1064.8],
  ['Soft drinks', 14, 918.35],
  ['Packaging', 8, 655.4],
];
const shareOf = (v) =>
  `<span class="row" style="gap:10px;justify-content:flex-end"><span class="bar" style="width:90px"><i style="width:${(v / TOTAL) * 100}%"></i></span><span style="width:44px;text-align:right">${((v / TOTAL) * 100).toFixed(1)}%</span></span>`;
const dots = `<span class="muted" style="font-weight:700;letter-spacing:1px">···</span>`;
const row = (name, items, value, more = dots) => [name, items, money(value), shareOf(value), more];
const HEAD = [['Category'], ['Items', 'r'], ['Value', 'r'], ['Share', 'r'], ['']];
const bold = (t) => `<b>${t}</b>`;
const list = table(HEAD, [
  ...CATS.map(([n, i, v]) => row(`<span class="semi">${n}</span>`, i, v)),
  row(cell2(`Festive menu &nbsp;${pill('', 'Archived')}`, '1 archived item still has value'), 0, 42.0),
  row(cell2('No category', '<a>Show these items</a>'), 10, 76.25, ''),
  [bold('Total'), bold(142), bold(money(TOTAL)), bold('100%'), ''],
]);
const INV_TABS = ['Stock items', 'Categories', 'Counts', 'Waste', 'Transfers', 'Needs attention'];
const event = (what, who) => `<div style="padding:10px 0;border-top:1px solid var(--border)"><div>${what}</div><div class="sub">${who}</div></div>`;

const page = (over = '') =>
  hq({
    active: 'Inventory',
    crumb: 'Inventory',
    title: 'Categories',
    actions: btn('New category', 'p', 'plus'),
    body: `
${tabs(INV_TABS, 'Categories')}
<div class="row" style="justify-content:space-between"><span class="muted">Your own groups of stock items. They change no account and no amount.</span><div class="row">${select('Camden High St &nbsp;')}</div></div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start">
<div style="display:flex;flex-direction:column;gap:12px"><div class="card" style="overflow:hidden">${list}</div>
<div class="row" style="gap:8px;color:var(--success)">${icon('check', 16)}The categories add up to the stock value, ${money(TOTAL)}.</div></div>
<div class="card pad"><div class="h2" style="margin-bottom:10px">History</div>
${event('<span class="semi">4 items</span> moved from Festive menu to Dry goods', 'Ana Costa · Dec 27, 11:20')}
${event('<span class="semi">Festive menu</span> archived', 'Ana Costa · Dec 27, 11:20')}
${event('<span class="semi">Meats</span> renamed to <span class="semi">Meat and fish</span>', 'Alex Morgan · Dec 22, 09:05')}
${event('<span class="semi">Soft drinks</span> added', 'Alex Morgan · Dec 22, 09:01')}
</div></div>${over}`,
  });

// ─── 1. The page ─────────────────────────────────────────────────────────────
boards['stock-categories'] = page();

// ─── 2. Its dialogs ──────────────────────────────────────────────────────────
const dialog = (title, body, footer) =>
  `<div class="card" style="width:440px;box-shadow:0 20px 50px rgba(15,23,42,.25)"><div class="pad" style="padding:20px 24px 8px"><div class="row" style="justify-content:space-between"><span style="font-size:18px;font-weight:600">${title}</span><span class="muted">✕</span></div></div><div style="padding:8px 24px 20px;display:flex;flex-direction:column;gap:14px">${body}</div><div class="row" style="justify-content:flex-end;padding:14px 24px;border-top:1px solid var(--border)">${footer}</div></div>`;
boards['stock-category-dialogs'] = page(
  `<div style="position:absolute;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;gap:24px;z-index:5">
${dialog(
  'Rename Meat and fish',
  `${field('Name', input('Dairy', 'border-color:var(--danger)'), '<span style="color:var(--danger)">There is already a category called Dairy. To make them one, move the items there.</span>')}<div class="sub">All 19 items follow, in past reports too. New category looks the same.</div>`,
  `${btn('Cancel')}${btn('Save', 'p')}`,
)}
${dialog(
  'Archive Soft drinks',
  `<div class="note warning">${icon('warn', 18, 'var(--warning)')}<div><span class="semi">14 items are in this category.</span> Move them first; then it can be archived.</div></div>
${field('Move the 14 items to', select('Wine'), 'Or to No category')}
${rows([
    ['Value moved', '$918.35'],
    ['Wine after this', '38 items · $6,548.35'],
  ])}
<div class="sub">No stock moves and nothing is posted. This is also how two categories become one.</div>`,
  `${btn('Cancel')}${btn('Move items and archive', 'p')}`,
)}
</div>`,
);

// ─── 3. Stock items by category ──────────────────────────────────────────────
const item = (name, sub, cat, type, qty, cost, value, tone = 'success', status = 'In stock') => [cell2(name, sub), cat, type, qty, cost, value, pill(tone, status)];
boards['stock-items-category'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Stock items',
  actions: `${btn('Log waste', '', 'trash')}${btn('Start a count', '', 'check')}${btn('New stock item', 'p', 'plus')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Stock value', money(TOTAL), '142 items at Camden High St')}
${tile('Dairy', '$1,846.25', '14 items · 10.0% of the stock')}
${tile('Low stock', '9', 'Reorder soon')}
${tile('Last count', 'Dec 9', 'Ana C.')}
</div>
${tabs(INV_TABS, 'Stock items')}
<div class="row" style="justify-content:space-between"><div class="row">${filter(['All 142', 'Food 96', 'Beverage 38', 'Packaging 8', 'Low stock 9'], 'All 142')}</div><div class="row"><div style="width:210px">${select('<span class="muted">Category:</span> Dairy')}</div><div class="input" style="width:220px"><span class="row muted" style="gap:8px">${icon('search', 16)}Search stock items</span></div></div></div>
<div class="card" style="overflow:hidden">${table(
    [['Stock item'], ['Category'], ['Type'], ['On hand', 'r'], ['Average cost', 'r'], ['Value', 'r'], ['Status']],
    [
      item('Parmigiano 24 months', 'Greco Foods · wheel ~38 kg', 'Dairy', 'Food', '41.0 kg', '$21.50 / kg', '$881.50'),
      item('Mozzarella fior di latte', 'Greco Foods · bag 1 kg', 'Dairy', 'Food', '14.2 kg', '$9.62 / kg', '$136.60'),
      item('Butter', 'Metro Dairy · block 5 kg', 'Dairy', 'Food', '18.0 kg', '$7.10 / kg', '$127.80'),
      item('Heavy cream', 'Metro Dairy · case 12 × 1 L', 'Dairy', 'Food', '6.0 L', '$4.40 / L', '$26.40', 'warning', 'Low stock'),
      item('Ricotta', 'Greco Foods · tub 1.5 kg', 'Dairy', 'Food', '9.0 kg', '$5.60 / kg', '$50.40'),
    ],
  )}</div>
<div class="sub">Type decides the accounts and stays as it is. Category is your own: the item form picks it from the list, with “New category” for people who may add one.</div>`,
});

// ─── 4. Stock value by category ──────────────────────────────────────────────
boards['stock-value-category'] = hq({
  active: 'Reports',
  crumb: 'Reports · Inventory',
  title: 'Stock value',
  actions: `${btn('Print', '', 'pr')}<span class="btn">Export ${icon('down', 16)}</span>`,
  body: `
${tabs(['Stock value', 'Usage', 'Theoretical vs actual', 'Waste', 'Price changes'], 'Stock value')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Stock value', money(TOTAL), 'At average cost, now')}
${tile('Food', '$11,216.80', 'Account 1200')}
${tile('Beverage', '$6,548.35', 'Account 1210')}
${tile('Packaging', '$655.40', 'Account 1220')}
</div>
<div class="row" style="justify-content:space-between"><div class="row">${filter(['By category', 'By item'], 'By category')}</div><span class="muted">Dec 27, 2026 · Camden High St</span></div>
<div class="card" style="overflow:hidden">${table(
    HEAD.slice(0, 4),
    [
      ...CATS.map(([n, i, v]) => row(`<a>${n}</a>`, i, v).slice(0, 4)),
      row(`Festive menu &nbsp;${pill('', 'Archived')}`, 0, 42.0).slice(0, 4),
      row('<a>No category</a>', 10, 76.25).slice(0, 4),
      [bold('Total'), bold(142), bold(money(TOTAL)), bold('100%')],
    ],
  )}</div>
<div class="sub">Print and Export have the same table, then every item with its category.</div>`,
});
