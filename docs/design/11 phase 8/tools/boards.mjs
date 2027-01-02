// The phase 8 boards, slice 1 (docs/phase-8-plan.md §4). One entry per PNG; render.mjs writes them. All names and amounts
// are made up; the bill's sums are the plan's example: net = quantity x price - discount, tax on the net, half-even.
import { account, btn, cell, cell2, field, filter, hq, icon, input, page, pill, rows, select, table, tabs, tile } from './lib.mjs';

export const boards = {};
const PUR_TABS = ['Purchase orders', 'Suppliers', 'Bills'];
const none = '<span class="muted">—</span>';

// ─── 1. A new bill, in lines ─────────────────────────────────────────────────
const bin = `<span class="muted">${icon('trash', 16)}</span>`;
const newLines = table(
  [['Description'], ['Account'], ['Qty', 'r'], ['Unit price', 'r'], ['Discount', 'r'], ['Tax %', 'r'], ['Tax', 'r'], ['Total', 'r'], ['']],
  [
    [cell('Gloves, box of 100', { w: '190px' }), cell('6300 Cleaning and su…', { w: '190px', down: true }), cell('4', { w: '58px', right: true }), cell('$12.50', { w: '88px', right: true }), cell('10%', { w: '80px', right: true }), cell('8.875', { w: '72px', right: true }), cell('$3.99', { w: '76px', right: true }), '<span class="semi">$48.99</span>', bin],
    [cell('Fridge repair', { w: '190px' }), cell('6520 Repairs and mai…', { w: '190px', down: true }), cell('1', { w: '58px', right: true }), cell('$120.00', { w: '88px', right: true }), cell('<span class="muted">% or $</span>', { w: '80px', right: true }), cell('0', { w: '72px', right: true }), cell('$0.00', { w: '76px', right: true }), '<span class="semi">$120.00</span>', bin],
  ],
);
boards['bill-new'] = hq({
  active: 'Purchasing',
  crumb: 'Purchasing · Bills',
  title: 'New bill',
  body: `
<div class="card pad" style="display:grid;grid-template-columns:1.4fr 1fr 1fr 1fr;gap:16px">
${field('Supplier', select('City Cleaning Supply'))}
${field('Invoice number', input('C-2291'))}
${field('Bill date', input('Dec 27, 2026'), 'Due Jan 26 (30 days)')}
${field('Total on the invoice', input('$168.99', 'border-color:var(--primary)'), 'As the supplier printed it')}
</div>
<div class="card" style="overflow:hidden">${newLines}
<div class="pad row" style="border-top:1px solid var(--border);justify-content:space-between">${btn('Add a line', '', 'plus')}<span class="sub">Tax is worked out for you. Change it by up to 5 cents when the invoice rounds another way.</span></div></div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;align-items:start">
<div class="note info">${icon('info', 18, 'var(--info)')}<div><span class="semi">For things that are not stock.</span> Goods you keep in stock come in by receiving a purchase order, which makes their bill. Tax is part of the cost and goes to each line's account.<br>A saved bill cannot be changed: a mistake is corrected with a credit note.</div></div>
<div class="card pad">${rows([
    ['Before discount', '$170.00'],
    ['Discount', '−$5.00'],
    ['Tax', '$3.99'],
    ['Bill total', '$168.99', true],
  ])}<div class="row" style="justify-content:space-between;margin-top:12px;color:var(--success)"><span class="row" style="gap:8px">${icon('check', 16)}Matches the invoice</span><span class="num">$0.00 difference</span></div></div>
</div>
<div class="row" style="justify-content:flex-end">${btn('Cancel')}${btn('Save bill for $168.99', 'p')}</div>`,
});

// ─── 2. One bill ─────────────────────────────────────────────────────────────
boards['bill-detail'] = hq({
  active: 'Purchasing',
  crumb: 'Purchasing · Bills',
  title: 'City Cleaning Supply · C-2291',
  actions: `${btn('Credit note')}${btn('Pay', 'p')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Total', '$168.99', 'Bill of Dec 27, 2026')}
${tile('Paid', '$100.00', '1 payment')}
${tile('Credited', '$12.25', '1 credit note')}
${tile('Still owed', '$56.74', `Due Jan 26 &nbsp;${pill('info', 'Open')}`)}
</div>
<div class="card" style="overflow:hidden"><div class="pad h2">What was bought</div>${table(
    [['#'], ['Description'], ['Account'], ['Qty', 'r'], ['Unit price', 'r'], ['Discount', 'r'], ['Tax', 'r'], ['Total', 'r'], ['Credited', 'r']],
    [
      ['1', 'Gloves, box of 100', account('6300', 'Cleaning and supplies'), '4', '$12.50', '−$5.00 <span class="muted">10%</span>', '$3.99 <span class="muted">8.875%</span>', '<span class="semi">$48.99</span>', '−$12.25'],
      ['2', 'Fridge repair', account('6520', 'Repairs and maintenance'), '1', '$120.00', none, none, '<span class="semi">$120.00</span>', none],
    ],
  )}</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px;align-items:start">
<div class="card" style="overflow:hidden"><div class="pad h2">Payments and credit notes</div>${table(
    [['Date'], ['What'], ['By'], ['Entry'], ['Amount', 'r']],
    [
      ['Dec 28, 10:12', cell2('Paid from the bank', 'TRF-8841'), 'Ana Costa', '<a>JE-002318</a>', '−$100.00'],
      ['Dec 28, 09:40', cell2('Credit note CN-77', 'Line 1 · one box damaged'), 'Ana Costa', '<a>JE-002311</a>', '−$12.25'],
    ],
  )}</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="row" style="justify-content:space-between"><span class="h2">In the books</span><a>JE-002304</a></div>
<table class="num"><tbody><tr><td style="padding:6px 0">6300 Cleaning and supplies</td><td class="r" style="padding:6px 0">$48.99</td><td class="r" style="padding:6px 0"></td></tr><tr><td style="padding:6px 0">6520 Repairs and maintenance</td><td class="r" style="padding:6px 0">$120.00</td><td></td></tr><tr><td style="padding:6px 0">2300 Accounts payable</td><td></td><td class="r" style="padding:6px 0">$168.99</td></tr></tbody></table>
<div class="sub">Entered by Ana Costa, Dec 27, 15:20</div></div></div>
<div class="sub">A bill for goods shows the delivery's lines and links to its purchase order. An older bill shows one line: its description and total.</div>`,
});

// ─── 3. Suppliers and account 2300 ───────────────────────────────────────────
const sup = (name, sub, terms, owed) => [cell2(name, sub), terms, owed === '$0.00' ? '<span class="muted">$0.00</span>' : owed];
boards['supplier-account'] = hq({
  active: 'Purchasing',
  crumb: 'Purchasing',
  title: 'Suppliers',
  actions: btn('New supplier', 'p', 'plus'),
  body: `
${tabs(PUR_TABS, 'Suppliers')}
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="row" style="justify-content:space-between"><span class="h2">Owed to suppliers, against ${account('2300', 'Accounts payable')}</span>${pill('success', 'Adds up')}</div>
<div class="row num" style="gap:32px"><div><div class="muted">Owed on bills</div><div style="font-size:22px;font-weight:600">$3,906.15</div></div><span class="muted" style="font-size:22px">+</span><div><div class="muted">Typed by hand in the journal</div><div style="font-size:22px;font-weight:600">$250.00</div></div><span class="muted" style="font-size:22px">=</span><div><div class="muted">Balance of 2300</div><div style="font-size:22px;font-weight:600">$4,156.15</div></div><div class="grow"></div>${btn('See the $250.00')}</div></div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 440px;gap:16px;align-items:start">
<div class="card" style="overflow:hidden">${table(
    [['Supplier'], ['Terms'], ['We owe', 'r']],
    [
      sup('Greco Foods', 'orders@grecofoods.example', 'Net 14', '$412.80'),
      sup('Metro Dairy', 'Sam, 555-0142', 'Net 7', '$226.40'),
      sup('Molino Rossi', 'Flour and dry goods', 'Net 30', '$1,180.00'),
      sup('Salumeria Bruni', 'Cured meats', 'Net 14', '$0.00'),
      sup('Metro Beverage', 'Drinks', 'Net 14', '$1,431.55'),
      sup('Pack &amp; Co', 'Takeaway packaging', 'Net 30', '$655.40'),
      sup('City Cleaning Supply', 'Expense only · not stock', 'Net 30', '$0.00'),
    ],
  )}</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="row" style="justify-content:space-between"><div><div class="h2">Greco Foods</div><div class="sub">Net 14 days</div></div>${btn('Edit')}</div>
<div class="card pad" style="border-radius:10px"><div class="muted">Owed on ${account('2300', 'Accounts payable')}</div><div class="num" style="font-size:24px;font-weight:600">$412.80</div><div class="sub">2 open bills, 1 overdue</div></div>
<div class="sub">Every bill of this supplier raises what is owed on this account; a payment or credit note lowers it.</div>
<div class="sep"></div><div class="semi">Items they sell</div>
${table([['Item'], ['Unit'], ['Price', 'r']], [['Mozzarella', 'Bag 1 kg', '$9.80'], ['San Marzano tomatoes', 'Tin 2.5 kg', '$4.15'], ['Olive oil', 'Can 5 L', '$59.00']])}
</div></div>`,
});

// ─── 4. A customer and account 1050 ──────────────────────────────────────────
boards['customer-account'] = hq({
  active: 'CRM',
  crumb: 'Customers',
  title: 'Dana Whitfield',
  actions: `${btn('Edit')}${btn('Record payment', 'p')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Visits', '14', 'First Mar 8, last Dec 19')}
${tile('Spent', '$612.30', 'Before tax, after refunds')}
${tile('Average bill', '$43.74', 'Before tax')}
${tile('Owes', '$84.50', `On ${account('1050', 'Owed by guests')}`)}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:16px;align-items:start">
<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:0">${tabs(['Bills', 'Guest credit'], 'Guest credit')}</div>${table(
    [['Date'], ['What'], ['Due'], ['Charged', 'r'], ['Paid', 'r'], ['Owes', 'r']],
    [
      ['Dec 19', 'Bill <a>#10451</a>', 'Jan 18', '$48.50', none, '$84.50'],
      ['Dec 12', 'Bill <a>#10407</a>', 'Jan 11', '$36.00', none, '$36.00'],
      ['Dec 1', 'Paid by card', none, none, '$60.00', '$0.00'],
      ['Nov 14', 'Bill <a>#10288</a>', 'Dec 14', '$60.00', none, '$60.00'],
    ],
  )}</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="row" style="justify-content:space-between"><span class="h2">Guest credit</span>${pill('success', 'Open')}</div>${rows([
    ['Account', account('1050', 'Owed by guests')],
    ['Owes', '$84.50'],
    ['Limit', '$200.00'],
    ['Pays within', '30 days'],
  ])}<div class="sub">Bills put on this customer's credit are booked on this account.</div><div class="row">${btn('Change limit')}${btn('Put on hold')}</div></div></div>
<div class="note info" style="align-items:center">${icon('eye', 18, 'var(--info)')}<div>People who may not open the books see the same words without a link: ${account('1050', 'Owed by guests', false)}.</div></div>`,
});

// ─── 5. Print, on a report ───────────────────────────────────────────────────
const LEDGER = [
  ['Dec 1', '', 'Opening balance', '', '', '$18,420.10'],
  ['Dec 1', 'JE-002011', 'Bank deposit · Camden High St', '$1,240.00', '', '$19,660.10'],
  ['Dec 2', 'JE-002024', 'Supplier payment · Metro Dairy', '', '$226.40', '$19,433.70'],
  ['Dec 2', 'JE-002029', 'Card payout', '$3,118.52', '', '$22,552.22'],
  ['Dec 3', 'JE-002041', 'Expense · Fridge repair', '', '$180.00', '$22,372.22'],
  ['Dec 4', 'JE-002058', 'Bank deposit · Camden High St', '$985.00', '', '$23,357.22'],
  ['Dec 4', 'JE-002063', 'Supplier payment · Greco Foods', '', '$1,012.75', '$22,344.47'],
];
const LEDGER_HEAD = [['Date'], ['Entry'], ['What'], ['Debit', 'r'], ['Credit', 'r'], ['Balance', 'r']];
boards['report-print'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'General ledger',
  body: `
<div class="row" style="justify-content:space-between"><div class="row">${select('1100 Bank checking account &nbsp;')}${filter(['This month', 'Last month', 'Custom'], 'This month')}</div><div class="row"><span class="btn" style="border-color:var(--primary);box-shadow:0 0 0 3px var(--primary-soft)">${icon('pr', 16)}Print</span><span class="btn">Export ${icon('down', 16)}</span></div></div>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">${tile('Opening', '$18,420.10', 'Dec 1')}${tile('In', '$41,206.77', 'Debits')}${tile('Out', '$36,118.02', 'Credits')}${tile('Closing', '$23,508.85', 'Dec 27')}</div>
<div class="card" style="overflow:hidden">${table(LEDGER_HEAD, LEDGER)}</div>
<div class="note info">${icon('info', 18, 'var(--info)')}<div><span class="semi">Print opens the whole report in a new tab</span>, with the same filters: every row, also those not on the screen. Print it from there with the browser's own Print.</div></div>
<div class="note warning">${icon('warn', 18, 'var(--warning)')}<div><span class="semi">When there is too much:</span> “This report has 14,210 rows. Print takes up to 10,000: choose fewer days, or export to Excel.” Rows are never left out silently.</div></div>`,
});

// ─── 6. What prints ──────────────────────────────────────────────────────────
const sheetPage = (body, foot) =>
  `<div style="width:620px;height:760px;background:#fff;box-shadow:0 4px 18px rgba(15,23,42,.25);padding:36px 40px 28px;display:flex;flex-direction:column;font-size:11px">${body}<div style="flex:1"></div><div class="row" style="justify-content:space-between;border-top:1px solid var(--border);padding-top:8px;color:var(--text-muted)"><span>Nonna's Kitchen · General ledger · Dec 1 to 27, 2026</span><span>${foot}</span></div></div>`;
const small = (html) => html.replaceAll('<td class="', '<td style="padding:6px 8px" class="').replaceAll('<th class="', '<th style="padding:6px 8px;font-size:10px" class="');
boards['report-print-pdf'] = page(
  'What prints',
  `<div class="board" style="width:1440px;height:900px;flex-direction:column;background:#3f444b">
<div style="height:56px;flex:none;background:#2b2f35;color:#fff;display:flex;align-items:center;gap:16px;padding:0 20px"><span class="semi">General ledger, Dec 1 to 27, 2026.pdf</span><span style="flex:1;text-align:center;opacity:.8">1 / 4</span>${icon('pr', 20, '#fff')}</div>
<div style="flex:1;display:flex;justify-content:center;gap:32px;padding:36px 0;overflow:hidden">
${sheetPage(
  `<div class="row" style="gap:12px"><span style="width:40px;height:40px;border-radius:8px;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">NK</span><div><div style="font-size:15px;font-weight:700">Nonna's Kitchen</div><div class="muted">Camden High St</div></div></div>
<div style="margin:18px 0 4px;font-size:18px;font-weight:700">General ledger</div><div class="muted" style="margin-bottom:14px">1100 Bank checking account · Dec 1 to Dec 27, 2026</div>${small(table(LEDGER_HEAD, [...LEDGER, ['Dec 5', 'JE-002070', 'Card payout', '$2,874.10', '', '$25,218.57'], ['Dec 6', 'JE-002084', 'Payroll', '', '$6,240.00', '$18,978.57']]))}`,
  'Page 1 of 4',
)}
${sheetPage(
  `${small(table(LEDGER_HEAD, [
    ['Dec 24', 'JE-002263', 'Card payout', '$3,402.18', '', '$24,410.62'],
    ['Dec 26', 'JE-002290', 'Bank deposit · Camden High St', '$1,105.00', '', '$25,515.62'],
    ['Dec 27', 'JE-002301', 'Expense · Rent', '', '$2,006.77', '$23,508.85'],
    ['', '', '<b>Total</b>', '<b>$41,206.77</b>', '<b>$36,118.02</b>', '<b>$23,508.85</b>'],
  ]))}<div class="muted" style="margin-top:16px">The table's head is on every page; the totals cover every row.</div>`,
  'Page 4 of 4',
)}
</div></div>`,
);
