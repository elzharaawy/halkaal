// The customer and discount boards. One entry per PNG; render.mjs writes them. Sums follow docs/promotions-plan.md:
// a discount comes off before tax, tax is worked out per line at 8.875%.
import {
  btn,
  cell2,
  choice,
  field,
  filter,
  hq,
  icon,
  input,
  modal,
  order,
  pad,
  pill,
  red,
  rows,
  select,
  sheet,
  table,
  tabs,
  terminal,
  tile,
} from './lib.mjs';

export const boards = {};

const lasagne = { name: 'Lasagne', price: '18.00' };
const beer = { name: 'Peroni draft', price: '7.00' };
const plain = order({
  lines: [lasagne, beer],
  totals: [
    ['Subtotal', '$25.00'],
    ['Tax 8.875%', '$2.22'],
    ['Total', '$27.22', 'total'],
  ],
  pay: '$27.22',
});
const dialogTitle = (title, sub) =>
  `<div style="font-size:20px;font-weight:600">${title}</div><div class="muted">${sub}</div>`;
const big = (text, kind = '') => btn(text, `${kind} lg`);

// ─── 1. Terminal: choose a discount ──────────────────────────────────────────
boards['terminal-discount'] = terminal({
  title: 'Discount',
  body: plain,
  over: sheet({
    w: 900,
    head: dialogTitle('Discount', 'Table 12 · #10482. You can give up to 10%, at most $10.00.'),
    body: `<div style="display:grid;grid-template-columns:1fr 300px;gap:24px">
<div style="display:flex;flex-direction:column;gap:14px">
<div class="filter"><span class="on" style="height:48px;padding:0 20px">Whole bill</span><span style="height:48px;padding:0 20px">Lasagne $18.00</span><span style="height:48px;padding:0 20px">Peroni draft $7.00</span></div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
${choice({ name: 'Regular guest', sub: '10% off', on: true })}
${choice({ name: 'Neighbors', sub: '5% off' })}
${choice({ name: 'Long wait', sub: '$2.00 off' })}
${choice({ name: 'Staff meal', sub: '50% off', lock: true })}
${choice({ name: 'Something was wrong', sub: '20% off', lock: true })}
${choice({ name: 'Other amount', sub: 'Type a % or $', lock: true })}
</div>
${field('Reason (optional)', input('<span class="muted">Shown to managers, not on the receipt</span>', 'height:48px'))}
</div>
<div style="padding:18px;border-radius:12px;background:var(--background);display:flex;flex-direction:column;gap:14px">
<div class="semi">The bill after it</div>
${rows([
  ['Subtotal', '$25.00'],
  ['Regular guest 10%', '−$2.50'],
  ['Tax 8.875%', '$2.00'],
  ['Total', '$24.50', true],
])}
<div class="small muted">Tax is worked out on the price after the discount. The kitchen sees no change.</div>
</div></div>`,
    footer: `${big('Cancel')}${big('Give $2.50 off', 'p')}`,
  }),
});

// ─── 2. Terminal: above the limit, a manager's PIN ───────────────────────────
boards['terminal-discount-approval'] = terminal({
  title: 'Manager approval needed',
  body: plain,
  over: sheet({
    w: 820,
    head: `<div class="row"><span style="width:48px;height:48px;border-radius:50%;background:var(--warning-soft);display:flex;align-items:center;justify-content:center">${icon('lock', 22, 'var(--warning)')}</span><div>${dialogTitle('Manager approval needed', '20% off the whole bill ($5.00) · more than the 10% you can give')}</div></div>`,
    body: `<div style="display:grid;grid-template-columns:1fr 280px;gap:28px">
<div style="display:flex;flex-direction:column;gap:10px"><div class="semi">Reason</div>
${['Food was cold', 'Wrong dish', 'Long wait', 'Other']
  .map((r, i) => choice({ name: r, sub: i === 3 ? 'Type it' : 'On the order and in the audit inbox', on: i === 0 }))
  .join('')}
<div class="small muted">Bill after it: $20.00 + $1.78 tax = <span class="semi">$21.78</span></div></div>
<div><div class="semi" style="text-align:center">Ana C. (Manager) PIN</div>${pad(3)}</div></div>`,
    footer: `${big('Cancel')}${big('Approve $5.00 off', 'p')}`,
  }),
});

// ─── 3. Terminal: the bill with its discount ─────────────────────────────────
boards['terminal-discount-applied'] = terminal({
  title: 'Order with a discount',
  body: order({
    lines: [lasagne, beer],
    totals: [
      ['Subtotal', '$25.00'],
      ['Regular guest 10% · Marco R. · Remove', '−$2.50', 'off'],
      ['Tax 8.875%', '$2.00'],
      ['Total', '$24.50', 'total'],
    ],
    pay: '$24.50',
  }),
});

// ─── 4. Terminal: pay with guest credit ──────────────────────────────────────
const method = (name, sub, on) =>
  `<div class="card" style="padding:18px 20px;${on ? 'border:2px solid var(--primary);background:var(--primary-soft)' : ''}"><div style="font-size:17px;font-weight:600">${name}</div><div class="small muted" style="margin-top:4px">${sub}</div></div>`;
boards['terminal-guest-credit'] = terminal({
  title: 'Pay with guest credit',
  crumb: `<span class="semi" style="color:var(--text)">‹ &nbsp;Table 12</span>`,
  body: `<div style="flex:1;padding:20px;display:grid;grid-template-columns:1fr 420px;gap:20px;align-content:stretch">
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card row" style="padding:20px 24px;justify-content:space-between;align-items:flex-end"><div><div class="muted">Amount due</div><div class="num" style="font-size:36px;font-weight:700;line-height:1.1">$24.50</div></div><div class="small muted num" style="text-align:right">Subtotal $25.00<br>Regular guest 10% −$2.50<br>Tax 8.875% $2.00</div></div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">${method('Cash', 'Drawer')}${method('Card', 'Card machine')}${method('Guest credit', 'Pay later, on an account', true)}</div>
<div class="note info">${icon('info', 18, 'var(--info)')}<div>This closes the bill and frees the table. The sale and its tax count today; the guest owes the money until they pay.</div></div>
<div class="small muted">No tip on guest credit: take a tip in cash or by card. The guest signs the printed slip.</div>
</div>
<div class="card" style="padding:20px;display:flex;flex-direction:column;gap:14px">
<div style="font-size:18px;font-weight:600">Whose account?</div>
<div class="input lg" style="font-size:16px">${icon('search', 18, 'var(--text-muted)')}whit</div>
${choice({ name: 'Dana Whitfield', sub: 'Phone ends 0142 · owes $84.50', on: true })}
<div class="row" style="min-height:64px;padding:10px 16px;border-radius:10px;border:1px solid var(--border);opacity:.6"><div class="grow"><div class="semi" style="font-size:15px">Whitman Studio</div><div class="small">On hold: ask a manager</div></div>${pill('danger', 'On hold')}</div>
<div style="padding:16px;border-radius:12px;background:var(--background)">${rows([
    ['Owes now', '$84.50'],
    ['This bill', '$24.50'],
    ['Limit', '$200.00'],
    ['Left after this', '$91.00', true],
  ])}</div>
<div style="flex:1"></div>
<span class="btn p lg" style="justify-content:center">Put $24.50 on Dana's account</span>
</div></div>`,
});

// ─── 5. Customers ────────────────────────────────────────────────────────────
const CRM_TABS = ['Customers', 'Guest credit'];
boards['customers'] = hq({
  active: 'CRM',
  crumb: 'CRM',
  title: 'Customers',
  actions: `${btn('Export', '', 'down')}${btn('Add customer', 'p', 'plus')}`,
  body: `
${tabs(CRM_TABS, 'Customers')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Customers', '248', '9 added this month')}
${tile('Came in the last 30 days', '96', '39% of them')}
${tile('Owed on guest credit', '$1,284.60', '4 accounts with a balance')}
${tile('May be e-mailed offers', '131', 'They said yes, with the date kept')}
</div>
<div class="row" style="justify-content:space-between">${filter(['All', 'Came in 30 days', 'Not seen for 90 days', 'Guest credit'], 'All')}<span class="search" style="width:300px">${icon('search', 16)}Name, phone or e-mail</span></div>
<div class="card" style="overflow:hidden">${table(
    [['Customer'], ['Contact'], ['Visits', 'r'], ['Spent', 'r'], ['Last visit'], ['Guest credit'], ['']],
    [
      [cell2('Dana Whitfield', 'Since Mar 2026'), cell2('(212) 555-0142', 'dana@example.com'), '14', '$612.30', 'Dec 19', `<span class="num">$84.50</span> <span class="muted">of $200</span>`, '›'],
      [cell2('Harbor Dental', 'Company'), cell2('(212) 555-0117', 'office@example.com'), '22', '$3,940.75', 'Dec 17', `<span class="num">$612.40</span> <span class="muted">of $1,000</span>`, '›'],
      [cell2('Camden Rowing Club', 'Company'), cell2('(212) 555-0163', 'club@example.com'), '9', '$2,118.00', 'Dec 14', `<span class="num">$468.20</span> <span class="muted">of $800</span>`, '›'],
      [cell2('Luis Ortega', 'Since Jan 2026'), cell2('(212) 555-0188', '<span class="muted">No e-mail</span>'), '6', '$287.40', 'Oct 6', pill('danger', 'On hold'), '›'],
      [cell2('Mei Tanaka', 'Since Aug 2026'), cell2('(212) 555-0129', 'mei@example.com'), '11', '$498.60', 'Dec 21', '<span class="muted">None</span>', '›'],
      [cell2('Joan Pell', 'Since Nov 2026'), cell2('(212) 555-0175', '<span class="muted">No e-mail</span>'), '2', '$71.85', 'Dec 5', '<span class="muted">None</span>', '›'],
    ],
  )}</div>
<div class="sub">1–6 of 248. Spent is what they paid for, before tax and after refunds. Guests of online orders are not added here on their own.</div>`,
});

// ─── 6. One customer ─────────────────────────────────────────────────────────
boards['customer-profile'] = hq({
  active: 'CRM',
  crumb: 'CRM · Customers',
  title: 'Dana Whitfield',
  actions: `${btn('Edit')}${btn('Record payment', 'p')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Visits', '14', 'First Mar 8, last Dec 19')}
${tile('Spent', '$612.30', 'Before tax, after refunds')}
${tile('Average bill', '$43.74', 'Before tax')}
${tile('Owes', '$84.50', '$115.50 left of a $200.00 limit')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start">
<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:0">${tabs(['Bills', 'Guest credit', 'Favorites'], 'Bills')}</div>${table(
    [['Date'], ['Bill'], ['Where'], ['Discount', 'r'], ['Total', 'r'], ['Paid with']],
    [
      ['Dec 19, 20:14', '<a>#10451</a>', 'Table 4', '−$4.95', '$48.50', pill('warning', 'Guest credit')],
      ['Dec 12, 19:32', '<a>#10407</a>', 'Table 12', '<span class="muted">—</span>', '$36.00', pill('warning', 'Guest credit')],
      ['Nov 28, 13:05', '<a>#10352</a>', 'Takeaway', '<span class="muted">—</span>', '$52.30', pill('muted', 'Card')],
      ['Nov 14, 20:41', '<a>#10288</a>', 'Table 7', '−$6.10', '$59.77', pill('muted', 'Cash')],
      ['Oct 30, 19:10', '<a>#10203</a>', 'Table 4', '<span class="muted">—</span>', '$41.37', pill('muted', 'Card')],
    ],
  )}<div class="pad sub" style="border-top:1px solid var(--border)">5 of 14 bills. A bill opens beside the page, as everywhere in HQ.</div></div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="h2">Contact</div>${rows([
    ['Phone', '(212) 555-0142'],
    ['E-mail', 'dana@example.com'],
    ['Offers by e-mail', 'Yes, since Mar 8'],
  ])}<div class="sep"></div><div class="small muted">Note</div><div>Likes the window table. Usually a party of two.</div><div class="sub">Do not write health details here.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="row" style="justify-content:space-between"><span class="h2">Guest credit</span>${pill('success', 'Open')}</div><div class="bar"><i style="width:42%"></i></div>${rows([
    ['Owes', '$84.50'],
    ['Limit', '$200.00'],
    ['Pays within', '30 days'],
  ])}<div class="row">${btn('Change limit')}${btn('Put on hold')}</div></div>
</div></div>
<div class="sub">Delete on request: the name and contact are removed, the bills and amounts stay in the books. Possible once nothing is owed.</div>`,
});

// ─── 7. Guest credit ─────────────────────────────────────────────────────────
const none = '<span class="muted">—</span>';
const accounts = table(
  [['Account'], ['Not due yet', 'r'], ['1–30 days late', 'r'], ['Over 30 days late', 'r'], ['Owes', 'r'], ['Limit', 'r'], ['Last payment'], ['Status'], ['']],
  [
    [cell2('Harbor Dental', '3 bills'), '$412.40', '$200.00', none, '$612.40', '$1,000.00', 'Dec 2, $540.00', pill('warning', 'Late'), btn('Record payment')],
    [cell2('Camden Rowing Club', '2 bills'), '$218.20', '$250.00', none, '$468.20', '$800.00', 'Dec 4, $340.00', pill('warning', 'Late'), btn('Record payment')],
    [cell2('Luis Ortega', '2 bills'), none, none, red('$119.50'), '$119.50', '$150.00', 'Sep 15, $40.00', pill('danger', 'On hold'), btn('Record payment')],
    [cell2('Dana Whitfield', '2 bills'), '$84.50', none, none, '$84.50', '$200.00', 'Dec 1, $60.00', pill('success', 'Open'), btn('Record payment')],
  ],
);
const creditPage = `
${tabs(CRM_TABS, 'Guest credit')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Owed to you', '$1,284.60', '4 of 12 accounts have a balance')}
${tile('Late', '$569.50', '3 accounts')}
${tile('Paid this month', '$940.00', '3 payments')}
${tile('Put on credit this month', '$715.10', '5 bills')}
</div>
<div class="row" style="justify-content:space-between">${filter(['With a balance', 'Late', 'On hold', 'All accounts'], 'With a balance')}<span class="search" style="width:260px">${icon('search', 16)}Find an account</span></div>
<div class="card" style="overflow:hidden">${accounts}</div>
<div class="row" style="justify-content:space-between"><span class="sub">The total equals the account "Owed by guests" on the balance sheet. An account on hold cannot take new bills.</span><span class="semi num">Total $1,284.60</span></div>`;
const creditBoard = (extra = '') =>
  hq({
    active: 'CRM',
    crumb: 'CRM',
    title: 'Guest credit',
    actions: `${btn('Export', '', 'down')}${btn('Open an account', 'p', 'plus')}`,
    body: creditPage + extra,
  });
boards['guest-credit'] = creditBoard();

// ─── 8. Guest credit: record a payment ───────────────────────────────────────
boards['guest-credit-payment'] = creditBoard(
  modal({
    w: 640,
    title: 'Record payment: Harbor Dental',
    sub: 'Owes $612.40',
    body: `
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('Amount', input('$400.00', 'border-color:var(--primary)'))}${field('Date', input('Dec 24, 2026'))}</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('Paid by', select('Bank transfer'), 'Or card, or cash into the open drawer')}${field('Reference (optional)', input('INV DEC'), 'Never a card number')}</div>
<div><div class="label">Pays the oldest bills first</div><div class="card" style="overflow:hidden">${table(
      [['Bill'], ['Due'], ['Owed', 'r'], ['This payment', 'r'], ['Left', 'r']],
      [
        ['#10311, Nov 18', red('Dec 18'), '$200.00', '$200.00', '$0.00'],
        ['#10398, Dec 9', 'Jan 8', '$262.40', '$200.00', '$62.40'],
        ['#10440, Dec 17', 'Jan 16', '$150.00', '$0.00', '$150.00'],
      ],
    )}</div></div>
<div class="row num" style="justify-content:space-between;font-weight:600"><span>Still owed after this</span><span>$212.40</span></div>
<div class="sub">No new sale and no new tax: both were counted when the bills were closed. A mistake is undone, never edited.</div>`,
    footer: `${btn('Cancel')}${btn('Record $400.00', 'p')}`,
  }),
);
