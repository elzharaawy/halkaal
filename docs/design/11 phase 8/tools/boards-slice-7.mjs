// The phase 8 boards, slice 7 (docs/phase-8-plan.md §10): orders from the table by QR. Names and amounts are made up.
import { btn, cell2, field, hq, icon, input, pill, select, table, terminal, tile } from './lib.mjs';
import { phone } from '../../07 storefront/tools/lib.mjs';

export const boards = {};
const card = (title, sub, body) =>
  `<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:10px"><div class="h2">${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${body}</div>`;
const kv = (a, b, cls = '') => `<div class="kv ${cls}"><span>${a}</span><span class="num">${b}</span></div>`;

// ─── the guest ───────────────────────────────────────────────────────────────
const line = (name, sub, price) =>
  `<div class="row" style="justify-content:space-between;align-items:flex-start"><div><div class="semi">${name}</div><div class="small muted">${sub}</div></div><span class="num">${price}</span></div>`;
boards['table-order'] = phone({
  title: 'Table 7',
  body: `
<div class="card pad" style="background:var(--primary-soft);border-color:transparent"><div class="semi">You are at Table 7</div><div class="small">Choose from the menu and send it to your waiter. You pay at the table as always.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:10px"><div class="h2">Your order</div>
${line('2 × Margherita', 'No basil', '$30.00')}
${line('1 × Peroni draft', '', '$7.00')}
<div class="sep"></div>
${kv('<span class="muted">Tax</span>', '$3.28')}${kv('Total', '$40.28', 'semi')}
<div class="card small muted" style="padding:12px;text-align:center">Human check</div>
${btn('Send to the waiter · $40.28', 'p')}
<div class="small muted">Nothing is cooked before your waiter accepts it. We ask for no name and no phone number.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="h2">Sent from this phone</div>
<div><div class="row" style="justify-content:space-between"><span class="semi">19:42 · $16.33</span>${pill('success', 'Accepted')}</div><div class="small muted">1 × Bruschetta, 1 × Peroni draft</div></div>
<div><div class="row" style="justify-content:space-between"><span class="semi">19:30 · $9.80</span>${pill('danger', 'Not accepted')}</div><div class="small muted">1 × Tiramisu · “Sold out tonight”</div></div>
<div><div class="row" style="justify-content:space-between"><span class="semi">19:15 · $16.33</span>${pill('neutral', 'No answer')}</div><div class="small muted">Please call a waiter.</div></div></div>`,
});

// ─── the waiter ──────────────────────────────────────────────────────────────
const b = (t, kind = '') => btn(t, kind).replace('style="', 'style="height:56px;font-size:17px;justify-content:center;');
const request = (tableName, left, sub, items, total, extra = '') =>
  `<div class="card pad" style="border:2px solid var(--warning);display:flex;flex-direction:column;gap:10px"><div class="row" style="justify-content:space-between"><div><div style="font-size:20px;font-weight:700">${tableName}</div><div class="muted">${sub}</div></div><span class="num" style="font-size:24px;font-weight:700;color:var(--warning)">${left}</span></div>${extra}${items
    .map(([n, p]) => kv(n, p))
    .join('')}<div class="sep"></div>${kv('With tax', total, 'semi')}<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${b('Reject')}${b('Accept', 'p')}</div></div>`;
boards['terminal-table-orders'] = terminal({
  title: 'Table orders',
  body: `<div style="padding:16px;display:flex;flex-direction:column;gap:16px;width:100%">
<div class="row" style="justify-content:space-between">${b('Back')}<div class="row" style="gap:10px">${pill('success', 'Taking table orders')}${b('15 min')}${b('30 min')}${b('60 min')}</div></div>
<div style="font-size:20px;font-weight:600">Waiting for an answer (2)</div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;align-items:start">
${request('Table 7', '8:12', 'Goes on bill #10482, $62.40 so far', [['2 × Margherita<div class="small muted">“No basil”</div>', '$30.00'], ['1 × Peroni draft', '$7.00']], '$40.28', `<div class="card pad" style="background:var(--warning-soft);border-color:transparent;padding:8px 12px"><b>Check age</b>: Peroni draft</div>`)}
${request('Table 3', '9:40', 'Opens a new bill', [['1 × Bruschetta', '$8.00']], '$8.71', `<div class="row" style="justify-content:space-between"><span>Guests</span><span class="row" style="gap:10px">${b('−')}<b>2</b>${b('+')}</span></div>`)}
</div>
<div style="font-size:20px;font-weight:600">Earlier</div>
<div class="card pad row" style="justify-content:space-between"><span>${pill('success', 'Accepted')} Table 7 · Marco Rossi, 19:43</span><span class="num">$16.33</span></div>
<div class="card pad row" style="justify-content:space-between"><span>${pill('danger', 'Rejected')} Table 7 · Ana Costa, 19:31 · Sold out tonight</span><span class="num">$9.80</span></div></div>`,
});

// ─── HQ ──────────────────────────────────────────────────────────────────────
const toggle = (on) =>
  `<span style="width:40px;height:22px;border-radius:11px;background:${on ? 'var(--primary)' : 'var(--border)'};display:inline-flex;align-items:center;padding:0 3px;justify-content:${on ? 'flex-end' : 'flex-start'}"><span style="width:16px;height:16px;border-radius:50%;background:#fff"></span></span>`;
const sw = (on, name, text, who) =>
  `<div class="row" style="gap:14px;align-items:flex-start">${toggle(on)}<div><div class="semi">${name}</div><div class="sub">${text}</div><div class="small muted">${who}</div></div></div>`;
boards['storefront-switches'] = hq({
  active: 'Settings',
  crumb: 'Settings · Locations',
  title: 'Storefront: Camden High St',
  actions: `${btn('View page')}${btn('Unpublish')}`,
  body: `
${card(
  'What guests can order',
  'The page shows the menu either way.',
  `<div class="pad" style="display:grid;grid-template-columns:1fr 1fr;gap:24px;border-top:1px solid var(--border)">
${sw(false, 'Pickup orders', 'Guests order from anywhere and pay when they pick it up.', 'Off')}
${sw(true, 'Table orders', 'Guests scan the code on their table; a waiter accepts each order.', 'Turned on by Alex Morgan, Dec 28, 2026')}
</div><div class="pad" style="padding-top:0"><div class="card pad" style="background:var(--info-soft);border-color:transparent">Print the codes again for tables: old ones open the menu only. <a style="color:var(--primary)">QR codes</a></div></div>`,
)}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start">
${card('Page', '', `<div class="pad" style="display:flex;flex-direction:column;gap:12px">${field('Web address', input('order.example.com/nonnas-camden'))}${field('Name shown', input("Nonna's Kitchen"))}</div>`)}
${card('Opening hours', '', table([['Day'], ['Opens'], ['Closes']], [['Monday', '11:30', '22:00'], ['Tuesday', '11:30', '22:00'], ['Wednesday', '11:30', '22:00']]))}
</div>`,
});

const qr = `<svg width="130" height="130" viewBox="0 0 13 13">${Array.from({ length: 169 }, (_, i) => ((i * 7 + ((i / 13) | 0) * 5) % 3 === 0 ? `<rect x="${i % 13}" y="${(i / 13) | 0}" width="1" height="1" fill="#0f172a"/>` : '')).join('')}</svg>`;
const code = (t, hint, sub) =>
  `<div class="card pad" style="display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center"><span class="muted small">Nonna's Kitchen</span><span class="h2">${t}</span>${qr}<span>${hint}</span><span class="small muted">${sub}</span></div>`;
boards['table-codes'] = hq({
  active: 'Operations',
  crumb: 'Operations',
  title: 'QR codes',
  actions: `${btn('Renew all table codes')}${btn('Print 14 codes', 'p')}`,
  body: `
<span class="muted">Guests scan one to open the menu. A table's code also takes orders: a waiter accepts each.</span>
<div class="card pad" style="background:var(--info-soft);border-color:transparent">A table's code is secret. If orders come from outside, renew it and print it again: the old one stops at once.</div>
<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px">
${code('Camden High St', 'Scan for our menu', '&nbsp;')}
${code('Table 1', 'Scan to order', 'Made Dec 28 · <a style="color:var(--primary)">Renew</a>')}
${code('Table 2', 'Scan to order', 'Made Dec 28 · <a style="color:var(--primary)">Renew</a>')}
${code('Table 3', 'Scan to order', 'Renewed Dec 29 · <a style="color:var(--primary)">Renew</a>')}
</div>`,
});

boards['report-table-orders'] = hq({
  active: 'Reports',
  crumb: 'Reports · Operations',
  title: 'Table orders',
  actions: `${btn('Print')}${btn('Export')}`,
  body: `
<div class="row" style="gap:10px">${select('Last 7 days')}${select('Camden High St')}</div>
<div class="tiles" style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px">
${tile('Requests', '48', 'Dec 22 – Dec 28')}${tile('Accepted', '41', '$1,204.80 with tax')}${tile('Rejected or no answer', '7', '4 rejected, 3 not answered')}${tile('Time to accept', '1 min 12 s', 'On average')}</div>
${card('By waiter', '', table([['Who'], ['Accepted', 'r'], ['Rejected', 'r'], ['Not answered', 'r'], ['Time to accept', 'r']], [['Marco Rossi', '29', '1', '–', '58 s'], ['Ana Costa', '12', '3', '–', '1 min 46 s'], ['Nobody', '–', '–', '3', '–']]))}
${card(
  'Requests',
  '',
  table(
    [['Sent'], ['Table'], ['Items'], ['With tax', 'r'], ['Result'], ['Answered by'], ['After', 'r'], ['Bill']],
    [
      ['Dec 28, 19:42', cell2('Table 7', 'Camden High St'), '1 × Bruschetta, 1 × Peroni draft', '$16.33', pill('success', 'Accepted'), 'Marco Rossi', '48 s', '<a style="color:var(--primary)">#10482</a>'],
      ['Dec 28, 19:30', cell2('Table 7', 'Camden High St'), '1 × Tiramisu', '$9.80', cell2(pill('danger', 'Rejected'), 'Sold out tonight'), 'Ana Costa', '1 min 10 s', '–'],
      ['Dec 28, 19:15', cell2('Table 7', 'Camden High St'), '1 × Bruschetta, 1 × Peroni draft', '$16.33', pill('neutral', 'No answer'), '–', '–', '–'],
    ],
  ),
)}`,
});
