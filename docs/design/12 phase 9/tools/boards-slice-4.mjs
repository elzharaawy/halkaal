// The phase 9 boards, slice 4 (docs/phase-9-plan.md §7): invoices (4a) and quotations (4b). Names and amounts are made up.
import { bold, btn, card, cell, cell2, field, files, hq, input, link, modal, muted, page, pill, rows, select, table, tile } from './lib.mjs';
import { phone } from '../../07 storefront/tools/lib.mjs';

export const boards = {};
const tiles = (...t) => `<div class="tiles" style="display:grid;grid-template-columns:repeat(${t.length},1fr);gap:16px">${t.join('')}</div>`;
const note = (tone, label, t) => `<div class="card pad row" style="gap:10px;background:var(--${tone}-soft);border-color:transparent">${label ? pill(tone, label) : ''}<span>${t}</span></div>`;
const cols = (n, ...c) => `<div style="display:grid;grid-template-columns:${n};gap:16px;align-items:start">${c.join('')}</div>`;
const pad = (t) => `<div class="card pad" style="display:flex;flex-direction:column;gap:12px">${t}</div>`;
const stack = (t) => `<div style="display:flex;flex-direction:column;gap:16px">${t}</div>`;
const h2 = (t) => `<div class="h2">${t}</div>`;
const pads = (t) => `<div class="pad" style="padding-top:0">${t}</div>`;
const chips = (on, ...t) => `<div class="filter">${t.map((x) => `<span style="${x === on ? 'background:var(--primary-soft);border-color:var(--primary);color:var(--primary)' : ''}">${x}</span>`).join('')}</div>`;
const box = (on, t) => `<div class="row" style="gap:10px"><span style="width:18px;height:18px;flex:none;border-radius:5px;border:2px solid var(--${on ? 'primary' : 'border'});background:${on ? 'var(--primary)' : 'transparent'};color:var(--on-primary);display:flex;align-items:center;justify-content:center;font-size:12px">${on ? '✓' : ''}</span><span>${t}</span></div>`;

// ─── 4a: invoices ────────────────────────────────────────────────────────────
const list = `
<div class="row" style="justify-content:space-between">${chips('All', 'All', 'Drafts (1)', 'To be paid', 'Late', 'Paid')}<div class="row">${select('This year')}</div></div>
${tiles(tile('To be paid', '$1,283.86', '2 invoices'), tile('Late', '$347.95', '1 invoice, 13 days'), tile('Invoiced this month', '$1,033.90', 'After credit notes $935.91'), tile('Drafts', '1', 'Not in the books'))}
${card(
  'Invoices',
  'Payments go to the oldest due first, over bills and invoices together.',
  table(
    [['Number'], ['Customer'], ['Day'], ['Due'], ['For'], ['Total', 'r'], ['Still owed', 'r'], ['']],
    [
      [muted('Draft'), link('Hill Street School'), muted('–'), muted('–'), 'Graduation lunch', '$1,240.00', muted('–'), pill('neutral', 'Draft')],
      [link('INV-000014'), link('Bright Dental'), 'Jan 14', 'Feb 13', cell2('Team lunch', 'Credit note $97.99'), '$1,033.90', '$935.91', pill('info', 'To be paid')],
      [link('INV-000013'), link('Oakwood Studio'), 'Jan 10', 'Feb 9', '3 bills from the till', '$214.59', muted('On the bills'), pill('neutral', 'For bills')],
      [link('INV-000012'), link('Marlow & Finch'), 'Dec 18', 'Jan 2', 'Room hire and drinks', '$347.95', '$347.95', pill('danger', '13 days late')],
      [link('INV-000011'), link('Bright Dental'), 'Dec 12', 'Jan 11', 'Holiday party', '$2,410.50', '$0.00', pill('success', 'Paid')],
    ],
  ),
)}`;
boards['invoices'] = hq({ active: 'CRM', h: 800, crumb: 'Customers', title: 'Invoices', actions: `${files}${btn('New invoice', 'p')}`, body: list });

const head = (kind) => pad(`${cols('1.3fr 1fr 1fr', field('Customer', select('Bright Dental')), field('Venue', select('Camden High St')), field('Their order number (optional)', input('PO-2231')))}
<div class="row" style="gap:10px">${chips(kind, 'Work outside the till', 'Bills already on the account')}</div>`);
const typedLine = (name, acc, qty, price, off, tax, total) => [cell(name, { w: '230px' }), cell(acc, { w: '200px', down: true }), cell(qty, { w: '64px', right: true }), cell(price, { w: '96px', right: true }), cell(off, { w: '88px', right: true }), cell(tax, { w: '120px', down: true }), `<span class="semi">${total}</span>`];
const form = `
${head('Work outside the till')}
${card(
  'Lines',
  'Takes no stock and prints no kitchen ticket. For food your kitchen makes, use a bill at the till and invoice that.',
  `${table(
    [['What'], ['Account'], ['Quantity', 'r'], ['Price', 'r'], ['Discount', 'r'], ['Tax'], ['Total', 'r']],
    [
      typedLine('Lunch box', '4020 Catering and invoices', '40', '$18.00', muted('% or $'), 'Sales 8.875%', '$783.90'),
      typedLine('Upstairs room, one day', '4020 Catering and invoices', '1', '$250.00', muted('% or $'), 'No tax', '$250.00'),
    ],
  )}<div class="pad">${btn('Add a line')}</div>`,
)}
${cols(
  '1.4fr 1fr',
  pad(`${cols('1fr 1fr', field('Due', select('30 days after the invoice day')), field('Note on the invoice', input('Team lunch, January 14')))}${box(false, 'This customer pays no sales tax')}${muted('Many states tax by the place of delivery. Tably does not work that out: ask your accountant.')}`),
  pad(rows([['Before tax', '$970.00'], ['Sales tax 8.875%', '$63.90'], ['Total', '$1,033.90', true], ['Owes now', '$0.00'], ['Left of the $1,500.00 limit after it', '$466.10']])),
)}`;
boards['invoice-new'] = hq({ active: 'CRM', h: 900, crumb: 'Customers · Invoices', title: 'New invoice', actions: `${btn('Save draft')}${btn('Issue…', 'p')}`, body: form });

boards['invoice-bills'] = hq({
  active: 'CRM',
  h: 800,
  crumb: 'Customers · Invoices',
  title: 'New invoice',
  actions: `${btn('Save draft')}${btn('Issue…', 'p')}`,
  body: `
${head('Bills already on the account').replace('Bright Dental', 'Oakwood Studio').replace('PO-2231', '')}
${note('info', 'Posts nothing', 'The till already put these sales and their tax in the books. The invoice is a list for the customer.')}
${card(
  'Bills on this account, not on an invoice yet',
  'Closed bills only.',
  table(
    [['', ''], ['Bill'], ['Day'], ['Venue'], ['Before tax', 'r'], ['Tax', 'r'], ['On the account', 'r'], ['Due']],
    [
      [box(true, ''), link('#10482'), 'Jan 3', 'Camden High St', '$88.00', '$7.81', '$95.81', 'Feb 2'],
      [box(true, ''), link('#10517'), 'Jan 6', 'Camden High St', '$64.10', '$5.69', '$69.79', 'Feb 5'],
      [box(true, ''), link('#10533'), 'Jan 9', 'Camden High St', '$45.00', '$3.99', '$48.99', 'Feb 8'],
      [box(false, ''), link('#10540'), 'Jan 10', 'Camden High St', '$22.00', '$1.95', '$23.95', 'Feb 9'],
      bold(['', '3 bills', '', '', '$197.10', '$17.49', '$214.59', '']),
    ],
  ),
)}`,
});

boards['invoice-issue'] = hq({
  active: 'CRM',
  h: 900,
  crumb: 'Customers · Invoices',
  title: 'New invoice',
  actions: `${btn('Save draft')}${btn('Issue…', 'p')}`,
  body: `${form}${modal({
    w: 560,
    title: 'Issue this invoice?',
    sub: 'Bright Dental · $1,033.90 · it gets the next number, INV-000014.',
    body: `${cols('1fr 1fr', field('Invoice day', select('Jan 14, 2027 (today)'), 'The day of the sale.'), field('Due', input('Feb 13, 2027')))}
${rows([['1050 Owed by guests', '$1,033.90'], ['4020 Catering and invoices', '−$970.00'], ['2100 Sales tax payable', '−$63.90']])}
${note('warning', '', 'An issued invoice cannot be changed. A credit note corrects it. Nothing is sent until you send it.')}`,
    footer: `${btn('Cancel')}${btn('Issue INV-000014', 'p')}`,
  })}`,
});

const issued = (credited) => `
${tiles(tile('Total', '$1,033.90', '$63.90 of it tax'), credited ? tile('Credit notes', '−$97.99', '1') : tile('Credit notes', '$0.00', 'None'), tile('Still owed', credited ? '$935.91' : '$1,033.90', 'Due Feb 13, 2027'), tile('Sent', 'Jan 14', 'By Ana Costa'))}
${cols(
  '1.7fr 1fr',
  stack(`${card('Lines', '', table([['What'], ['Quantity', 'r'], ['Price', 'r'], ['Tax', 'r'], ['Total', 'r']], [
    [credited ? cell2('Lunch box', '5 given back') : 'Lunch box', '40', '$18.00', '$63.90', '$783.90'],
    ['Upstairs room, one day', '1', '$250.00', '$0.00', '$250.00'],
    bold(['Total', '', '', '$63.90', '$1,033.90']),
  ]))}
${card('Credit notes and payments', 'Payments of this customer go to the oldest due first.', table([['Day'], ['What'], ['By'], ['Entry'], ['Amount', 'r']], [
    ...(!credited ? [] : [['Jan 15', cell2(link('CN-000003'), 'Not delivered: 5 × Lunch box'), 'Alex Morgan', link('JE-000498'), '−$97.99']]),
    ['Jan 14', cell2('Issued', 'INV-000014'), 'Ana Costa', link('JE-000492'), '$1,033.90'],
  ]))}`),
  stack(`${pad(`${h2('Bright Dental')}<div>12 Market Street<br>Brooklyn, NY 11201</div>${muted('As it was on Jan 14. A new address changes no issued invoice.')}${rows([['Venue', 'Camden High St'], ['Their order number', 'PO-2231'], ['Quotation', link('QUO-000008')]])}`)}
${pad(`${h2('E-mails')}<div class="row" style="justify-content:space-between"><div><div>office@bright-dental.example</div>${muted('Jan 14, 16:20 · Ana Costa')}</div>${pill('success', 'Sent')}</div>`)}`),
)}`;
const issuedPage = (over = '', credited = true) => hq({ active: 'CRM', h: 860, crumb: 'Customers · Invoices', title: 'INV-000014', actions: `${btn('Download PDF')}${btn('Credit note…')}${btn('Send by e-mail…', 'p')}`, body: `${issued(credited)}${over}` });
boards['invoice'] = issuedPage();
boards['invoice-credit'] = issuedPage(
  modal({
    w: 640,
    title: 'Credit note for INV-000014',
    sub: 'The invoice stays as it is. The customer owes less from today.',
    body: `${table([['What'], ['Left', 'r'], ['Give back', 'r'], ['With tax', 'r']], [['Lunch box', '40', cell('5', { w: '72px', right: true, on: true }), '$97.99'], ['Upstairs room, one day', '1', cell('0', { w: '72px', right: true }), '$0.00']])}
${field('Why', chips('Not delivered', 'Wrong price', 'Not delivered', 'Agreed afterwards', 'Another reason…'))}
${rows([['Owes now', '$1,033.90'], ['Credit note', '−$97.99'], ['Still owes', '$935.91', true]])}
${note('info', '', `They will not pay? Use ${link('Write off')} on the customer’s page: that needs two people and keeps the sales tax.`)}`,
    footer: `${btn('Cancel')}${btn('Give back $97.99', 'p')}`,
  }),
  false,
);

const pl = (a, b, c, d, s = '') => `<div style="display:grid;grid-template-columns:1fr 80px 110px 120px;padding:12px 0;border-bottom:1px solid #e2e8f0;${s}"><span>${a}</span><span style="text-align:right">${b}</span><span style="text-align:right">${c}</span><span style="text-align:right">${d}</span></div>`;
const pt = (a, b, s = '') => `<div style="display:flex;justify-content:space-between;padding:6px 0;${s}"><span>${a}</span><span>${b}</span></div>`;
boards['invoice-paper'] = page(
  'Invoice',
  `<div class="board" style="width:900px;height:1140px;padding:32px;justify-content:center"><div class="num" style="width:816px;background:#fff;color:#0f172a;padding:56px;font-size:14px;line-height:1.5;box-shadow:0 8px 24px rgba(15,23,42,.15)">
<div style="display:flex;justify-content:space-between"><div><div style="font-size:22px;font-weight:700">Nonna’s Kitchen</div><div>Nonna’s Kitchen LLC<br>84 Harbor Street, Brooklyn, NY 11201<br>Tax number 12-3456789</div></div><div style="text-align:right"><div style="font-size:26px;font-weight:700">Invoice</div><div style="font-weight:600">INV-000014</div></div></div>
<div style="display:flex;justify-content:space-between;margin:40px 0 28px"><div><div style="color:#64748b">Bill to</div><div style="font-weight:600">Bright Dental</div><div>12 Market Street<br>Brooklyn, NY 11201</div></div><div style="width:260px">${pt('Invoice day', 'Jan 14, 2027')}${pt('<b>Due</b>', '<b>Feb 13, 2027</b>')}${pt('Your order number', 'PO-2231')}</div></div>
${pl('What', 'Quantity', 'Price', 'Before tax', 'color:#64748b')}${pl('Lunch box', '40', '$18.00', '$720.00')}${pl('Upstairs room, one day<div style="color:#64748b">No sales tax</div>', '1', '$250.00', '$250.00')}
<div style="width:300px;margin:24px 0 0 auto">${pt('Before tax', '$970.00')}${pt('Sales tax 8.875% on $720.00', '$63.90')}${pt('Total', '$1,033.90', 'font-size:20px;font-weight:700;border-top:2px solid #0f172a;margin-top:8px;padding-top:10px')}</div>
<div style="margin-top:56px"><div style="font-weight:600">How to pay</div><div>By bank to Nonna’s Kitchen LLC, Harbor Bank, routing 000000000, account 0000000000.<br>Please write INV-000014 with your payment.</div></div>
<div style="margin-top:32px;color:#64748b">Team lunch, January 14. Thank you.</div></div></div>`,
);

boards['invoice-settings'] = hq({
  active: 'Settings',
  h: 860,
  crumb: 'Settings',
  title: 'Invoices',
  actions: btn('Save', 'p'),
  body: `${cols(
    '1.3fr 1fr',
    stack(`${pad(`${h2('How to pay')}${muted('Printed on every invoice. Only owners change it, and each change is listed below.')}<div class="input" style="height:92px;align-items:flex-start;padding-top:10px">By bank to Nonna’s Kitchen LLC, Harbor Bank, routing 000000000, account 0000000000.</div>${note('warning', '', 'Changed bank details are a common fraud. Tell your customers by phone, not only by e-mail.')}`)}
${pad(`${h2('For new invoices')}${cols('1fr 1fr', field('Due after', select('The account’s own days')), field('Account for lines', select('4020 Catering and invoices')))}`)}`),
    pad(`${h2('Numbers')}${field('First invoice', input('INV-000001'), 'Can be changed until the first invoice is issued.')}${rows([['Last invoice', 'INV-000014'], ['Last credit note', 'CN-000003'], ['Last quotation', 'QUO-000008']])}`),
  )}
${card('Changes', '', table([['When'], ['Who'], ['What'], ['Before'], ['After']], [
    ['Jan 4, 10:12', 'Alex Morgan', 'How to pay', 'account 1111111111', 'account 0000000000'],
    ['Jan 2, 09:30', 'Alex Morgan', 'Account for lines', '4000 Food sales', '4020 Catering and invoices'],
  ]))}`,
});

boards['sales-invoices'] = hq({
  active: 'Reports',
  h: 760,
  crumb: 'Reports · Sales',
  title: 'Sales summary',
  actions: `${select('All locations')}${files}`,
  body: `
<div class="row" style="gap:10px">${select('This month')}${muted('Jan 1 – Jan 31, 2027')}</div>
${tiles(tile('Net sales', '$42,180.00', 'Before tax, after refunds'), tile('Sales tax', '$3,683.10', ''), tile('Average bill', '$31.53', '1,310 bills at the till and online'), tile('Invoices', '$880.00', '1 invoice, 1 credit note'))}
${note('success', 'Matches', 'Net sales and tax equal the books for these days.')}
${card('By channel', 'Adds up to the totals above.', table([['Channel'], ['Bills', 'r'], ['Net sales', 'r'], ['Tax', 'r'], ['Share', 'r']], [
    ['In the venue', '1,214', '$38,410.00', '$3,379.42', '91.1%'],
    ['Online pickup', '96', '$2,890.00', '$247.77', '6.8%'],
    [cell2('Invoices', 'Work outside the till; not in bills, items, hours or staff'), muted('–'), '$880.00', '$55.91', '2.1%'],
    bold(['Total', '1,310', '$42,180.00', '$3,683.10', '100%']),
  ]))}`,
});

// ─── 4b: quotations ──────────────────────────────────────────────────────────
boards['quotations'] = hq({
  active: 'CRM',
  h: 760,
  crumb: 'Customers',
  title: 'Quotations',
  actions: btn('New quotation', 'p'),
  body: `
${chips('All', 'All', 'Waiting for an answer', 'Accepted', 'Declined', 'Ended')}
${tiles(tile('Waiting', '$2,480.00', '2 quotations'), tile('Accepted, not invoiced', '$1,033.90', '1 draft to look at'), tile('Ending this week', '1', 'Marlow & Finch'))}
${card('Quotations', 'Nothing here is in the books.', table([['Number'], ['Customer'], ['For'], ['Sent'], ['Prices until'], ['Total', 'r'], ['']], [
    [link('QUO-000010'), link('Marlow & Finch'), 'Spring dinner, 30 people', 'Jan 5', 'Jan 16', '$1,860.00', pill('warning', 'Waiting')],
    [link('QUO-000009'), link('Hill Street School'), cell2('Teachers’ breakfast', 'Second version'), 'Jan 4', 'Feb 3', '$620.00', pill('warning', 'Waiting')],
    [link('QUO-000008'), link('Bright Dental'), 'Team lunch', 'Jan 5', 'Feb 4', '$1,033.90', pill('success', 'Accepted')],
    [link('QUO-000007'), link('Oakwood Studio'), 'Launch party', 'Dec 11', 'Jan 10', '$3,200.00', pill('neutral', 'Ended')],
    [link('QUO-000006'), link('Bright Dental'), cell2('Summer party', '“Too many people for us”'), 'Dec 2', 'Jan 1', '$4,150.00', pill('danger', 'Declined')],
  ]))}`,
});
const gl = (a, b, sub = '') => `<div class="row" style="justify-content:space-between;align-items:flex-start"><div><div class="semi">${a}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</div><span class="num">${b}</span></div>`;
boards['quotation-guest'] = phone({
  title: 'Quotation',
  body: `
<div class="card pad" style="display:flex;flex-direction:column;gap:4px"><div class="small muted">QUO-000008 for Bright Dental</div><div style="font-size:20px;font-weight:700">Team lunch</div><div class="small">Prices hold until Feb 4, 2027.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px">${gl('Lunch box', '$720.00', '40 × $18.00')}${gl('Upstairs room, one day', '$250.00', 'No sales tax')}<div class="sep"></div>${gl('<span class="muted" style="font-weight:400">Sales tax 8.875%</span>', '$63.90')}${gl('Total', '<b>$1,033.90</b>')}</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="h2">Your answer</div>${field('Your name', input('Jamie Reed'))}${btn('Yes, accept', 'p')}${btn('No, thank you')}<div class="small muted">You pay nothing now. After a yes, Nonna’s Kitchen sends you an invoice. We keep your name and the time of your answer.</div></div>`,
});
boards['quotation-yes'] = hq({
  active: 'CRM',
  h: 760,
  crumb: 'Customers · Quotations',
  title: 'QUO-000008',
  actions: `${btn('Download PDF')}${btn('Open the draft invoice', 'p')}`,
  body: `
${note('success', 'Accepted', 'Jamie Reed said yes on Jan 7 at 09:41. A draft invoice was made. It is not in the books until somebody issues it.')}
${cols(
  '1.7fr 1fr',
  card('Lines', 'Version 1, as accepted.', table([['What'], ['Quantity', 'r'], ['Price', 'r'], ['Tax', 'r'], ['Total', 'r']], [
    ['Lunch box', '40', '$18.00', '$63.90', '$783.90'],
    ['Upstairs room, one day', '1', '$250.00', '$0.00', '$250.00'],
    bold(['Total', '', '', '$63.90', '$1,033.90']),
  ])),
  pad(`${h2('What happened')}${[['Jan 7, 09:41', 'Accepted by Jamie Reed on the link'], ['Jan 5, 15:10', 'Sent to office@bright-dental.example by Ana Costa'], ['Jan 5, 15:02', 'Made by Ana Costa']].map(([a, b]) => `<div><div class="small muted">${a}</div><div>${b}</div></div>`).join('')}`),
)}`,
});

boards['quotation-new'] = hq({
  active: 'CRM',
  h: 820,
  crumb: 'Customers · Quotations',
  title: 'New quotation',
  actions: `${btn('Save draft')}${btn('Send…', 'p')}`,
  body: `
${pad(cols('1fr 1fr 1fr', field('Customer', select('Bright Dental')), field('Venue', select('Camden High St')), field('What it is for', input('Team lunch'), 'The heading the customer sees.')))}
${card(
  'Lines',
  'Worked out as on an invoice.',
  `${table(
    [['What'], ['Account'], ['Quantity', 'r'], ['Price', 'r'], ['Discount', 'r'], ['Tax'], ['Total', 'r']],
    [
      typedLine('Lunch box', '4020 Catering and invoices', '40', '$18.00', muted('% or $'), 'Sales 8.875%', '$783.90'),
      typedLine('Upstairs room, one day', '4020 Catering and invoices', '1', '$250.00', muted('% or $'), 'No tax', '$250.00'),
    ],
  )}<div class="pad">${btn('Add a line')}</div>`,
)}
${cols('1.7fr 1fr', pad(`${field('Note on the quotation', input('Delivery included.'))}${box(false, 'This customer pays no sales tax')}${muted('Nothing is booked: a quotation is not a sale and not a debt. After a yes there is a draft invoice, and a person issues it.')}`), pad(rows([['Before tax', '$970.00'], ['Sales tax 8.875%', '$63.90'], ['Total', '$1,033.90', true]])))}`,
});
boards['quotation-send'] = hq({
  active: 'CRM',
  h: 820,
  crumb: 'Customers · Quotations',
  title: 'Draft for Bright Dental',
  actions: `${btn('Throw away')}${btn('Change')}${btn('Send…', 'p')}`,
  body: `${card('Lines', '', table([['What'], ['Quantity', 'r'], ['Price', 'r'], ['Tax', 'r'], ['Total', 'r']], [
    ['Lunch box', '40', '$18.00', '$63.90', '$783.90'],
    ['Upstairs room, one day', '1', '$250.00', '$0.00', '$250.00'],
    bold(['Total', '', '', '$63.90', '$1,033.90']),
  ]))}${modal({
    w: 560,
    title: 'Send this quotation?',
    sub: 'Bright Dental · $1,033.90 · it gets the next number, QUO-000008.',
    body: `${field('Prices hold until', input('Feb 4, 2027'), 'The last day to say yes.')}${field('E-mail to (optional)', input('office@bright-dental.example'), 'With the link and the PDF. Or leave it empty and copy the link yourself.')}
${note('warning', '', 'What was sent does not change. “Change” makes a new version with a new link. Whoever has the link can answer.')}`,
    footer: `${btn('Cancel')}${btn('Send QUO-000008', 'p')}`,
  })}`,
});
