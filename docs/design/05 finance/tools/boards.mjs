// The finance and reports boards (docs/phase-5-plan.md §9). One entry per PNG; render.mjs writes them.
import {
  bars,
  btn,
  cell2,
  field,
  filter,
  green,
  hq,
  icon,
  input,
  lineChart,
  modal,
  ok,
  pill,
  red,
  select,
  share,
  table,
  tabs,
  tile,
  warnRow,
} from './lib.mjs';

export const boards = {};

const star = '<span style="color:var(--warning);font-size:16px">★</span>';
const SALES_TABS = ['Summary', 'By item', 'By staff'];
const OPS_TABS = ['Covers & table turns', 'Kitchen times', 'Voids & refunds'];
const FIN_TABS = ['Profit & loss', 'Balance sheet', 'Journal', 'General ledger', 'Trial balance'];
const MONEY_TABS = ['Bank & payouts', 'Sales tax', 'Tips', 'Month end'];
const range = (on) => filter(['Today', 'Yesterday', 'Last 7 days', 'This month', 'Last month', 'Custom…'], on);
const card = (title, right, body, style = '') =>
  `<div class="card" style="overflow:hidden;${style}"><div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">${title}</span>${right}</div>${body}</div>`;

// ─── 1. Reports hub (slice 1) ───────────────────────────────────────────────
const report = (name, sub, fav = false, lock = false) =>
  `<div class="card" style="padding:14px 16px;display:flex;align-items:center;gap:12px;${fav ? 'border-color:var(--primary)' : ''}"><div class="grow"><div class="semi">${name}</div><div class="sub">${sub}</div></div>${lock ? icon('lock', 16, 'var(--text-muted)') : fav ? star : `<span class="muted">›</span>`}</div>`;
const section = (name, ic, items) =>
  `<div><div class="row semi" style="gap:8px;margin-bottom:10px">${icon(ic, 18)}${name}</div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">${items.join('')}</div></div>`;
const hubBody = `
<div class="row" style="justify-content:space-between"><span class="muted">Camden High St · sales and operations are near real-time; finance follows the books</span>${btn('Schedule', '', 'bell')}</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:24px;flex:1;min-height:0">
<div style="display:flex;flex-direction:column;gap:20px">
${section('Sales', 'rep', [report('Sales summary', 'Net, tax, tips, by day and hour', true), report('Sales by item', 'Units, revenue, mix, margin'), report('Sales by staff', 'Orders, covers, tips per person')])}
${section('Operations', 'ops', [report('Covers & table turns', 'Seats used, time at the table'), report('Kitchen times', 'Ticket to bump, by station'), report('Voids & refunds', 'With reasons and approvers')])}
${section('Inventory', 'inv', [report('Stock value', 'Weighted average cost'), report('Theoretical vs actual', 'What sales explain'), report('Waste', 'By reason and item')])}
${section('Finance', 'fin', [report('Profit & loss', 'Consolidated or by location', true), report('Balance sheet', 'As of any date'), report('Sales tax report', 'Per rate, per period')])}
</div>
<div class="card pad" style="align-self:start"><div class="h2" style="margin-bottom:14px">Scheduled</div>
${[
  ['Daily flash', 'Every day 11:30 pm · 3 people'],
  ['Weekly P&L by location', 'Mondays 7:00 am · 2 people'],
  ['Stock variance', 'After each count'],
  ['Sales tax report', 'Monthly, on the 1st'],
]
  .map(([a, b]) => `<div class="row" style="margin-bottom:14px;align-items:flex-start"><span class="iconbtn" style="width:32px;height:32px">${icon('bell', 16)}</span><div><div class="semi">${a}</div><div class="sub">${b}</div></div></div>`)
  .join('')}
<div class="sep" style="margin:4px 0 12px"></div><div class="sub">Each person gets the reports their own role may see, as a CSV with a link to HQ.</div></div>
</div>`;
boards['reports-hub'] = hq({ active: 'Reports', crumb: 'Reports', title: 'Reports', body: hubBody });

// ─── 2. Sales summary (slice 1) ─────────────────────────────────────────────
const days = [1310, 1420, 1580, 2310, 2860, 3120, 2040, 1360, 1490, 1610, 2380, 2950, 3240, 2110, 1400, 1530, 1680, 2440, 3010, 3330, 2190];
const prev = [1240, 1350, 1490, 2210, 2700, 2980, 1960, 1290, 1400, 1560, 2260, 2790, 3050, 2010, 1330, 1460, 1590, 2300, 2840, 3110, 2080];
boards['sales-summary'] = hq({
  active: 'Reports',
  crumb: 'Reports',
  title: 'Sales summary',
  actions: `${btn('Camden High St', '', 'down')}${btn('Compare: previous period', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(SALES_TABS, 'Summary')}
<div class="row" style="justify-content:space-between">${range('This month')}<span class="muted">1 Dec to 21 Dec · trading days · Camden High St</span></div>
<div class="tiles" style="grid-template-columns:repeat(5,1fr)">
${tile('Net sales', '$48,210.40', `${green('+6.8%')} vs 1 Nov to 21 Nov`)}
${tile('Orders', '1,312', `${green('+4.1%')} · 2,486 covers`)}
${tile('Average order', '$36.75', `${green('+2.6%')} · before tax`)}
${tile('Tips', '$6,940.15', '14.4% of net · held to pay out')}
${tile('Refunds', '$412.80', '9 refunds · 0.9% of net')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 372px;gap:16px">
<div class="card pad"><div class="row" style="justify-content:space-between;margin-bottom:8px"><span class="h2">Net sales per day</span><span class="row small muted" style="gap:16px"><span class="row" style="gap:6px"><i style="width:16px;height:2px;background:var(--primary);display:inline-block"></i>December</span><span class="row" style="gap:6px"><i style="width:16px;height:0;border-top:2px dashed var(--text-muted);display:inline-block"></i>November</span></span></div>
${lineChart({ a: days, b: prev, w: 660, h: 150, max: 3600, labels: [[0, '1 Dec'], [7, '8 Dec'], [14, '15 Dec'], [20, '21 Dec']] })}</div>
<div class="card pad"><div class="row" style="justify-content:space-between;margin-bottom:8px"><span class="h2">By hour</span><span class="sub">net, all days</span></div>
${bars({ values: [3, 18, 46, 41, 14, 9, 22, 58, 71, 52, 27], labels: ['11a', '', '1p', '', '3p', '', '5p', '', '7p', '', '9p'], hi: 8, w: 330, h: 150 })}</div>
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 372px;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden;align-self:start">${table(
    [['Category'], ['Orders', 'r'], ['Units', 'r'], ['Net', 'r'], ['Tax', 'r'], ['Gross', 'r'], ['vs Nov', 'r']],
    [
      ['Pizza', '684', '1,190', '$16,182.00', '$1,436.15', '$17,618.15', green('+8.2%')],
      ['Pasta', '512', '734', '$12,040.50', '$1,068.60', '$13,109.10', green('+5.1%')],
      ['Cocktails', '402', '851', '$9,190.80', '$815.68', '$10,006.48', green('+11.4%')],
      ['Wine', '297', '455', '$10,797.10', '$958.24', '$11,755.34', red('−1.9%')],
      ['<span class="semi">Total</span>', '<span class="semi">1,312</span>', '<span class="semi">3,230</span>', '<span class="semi">$48,210.40</span>', '<span class="semi">$4,278.67</span>', '<span class="semi">$52,489.07</span>', green('+6.8%')],
    ],
  )}</div>
<div class="card pad" style="align-self:start"><div class="h2" style="margin-bottom:12px">Payments</div>
${share('Card', 78, '$40,912.30')}${share('Cash', 22, '$11,576.77')}
<div class="sep" style="margin:4px 0 12px"></div>
<div class="kv"><span class="muted">Tax, Sales tax 8.875%</span><span class="num">$4,278.67</span><span class="muted">Tips (card $6,512.40 · cash $427.75)</span><span class="num">$6,940.15</span><span class="muted">Refunds given back</span><span class="num">−$412.80</span></div>
<div class="row small" style="margin-top:12px;gap:6px;color:var(--success)">${icon('check', 14, 'var(--success)')}Matches the books for these days</div></div>
</div>`,
});

// ─── 3. Sales by item (slice 2) ─────────────────────────────────────────────
const cls = { Star: 'success', Plowhorse: 'info', Puzzle: 'warning', Dog: 'danger' };
boards['sales-by-item'] = hq({
  active: 'Reports',
  crumb: 'Reports',
  title: 'Sales by item',
  actions: `${btn('Camden High St', '', 'down')}${btn('All categories', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(SALES_TABS, 'By item')}
<div class="row" style="justify-content:space-between">${range('This month')}<span class="muted">1 Dec to 21 Dec · refunds taken off · voids left out</span></div>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Items sold', '3,230', '128 menu items · 46 with modifiers')}
${tile('Net sales', '$48,210.40', 'Before tax, after refunds')}
${tile('Recipe cost', '$13,691.75', '28.4% of net · today’s recipe costs')}
${tile('Without a recipe', '4 items', '$1,212.00 of sales not costed')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden;align-self:start">${table(
    [['Menu item'], ['Sold', 'r'], ['Net', 'r'], ['Mix', 'r'], ['Cost each', 'r'], ['Margin', 'r'], ['Class']],
    [
      [cell2('Margherita', 'Pizza'), '412', '$6,180.00', '12.8%', '$3.42', '77.2%', pill(cls.Star, 'Star')],
      [cell2('Spaghetti carbonara', 'Pasta'), '296', '$5,624.00', '11.7%', '$4.95', '73.9%', pill(cls.Star, 'Star')],
      [cell2('Diavola', 'Pizza'), '254', '$4,572.00', '9.5%', '$5.10', '71.7%', pill(cls.Plowhorse, 'Plowhorse')],
      [cell2('Negroni', 'Cocktails'), '238', '$3,332.00', '6.9%', '$2.20', '84.3%', pill(cls.Star, 'Star')],
      [cell2('Truffle tagliatelle', 'Pasta'), '61', '$1,708.00', '3.5%', '$8.40', '70.0%', pill(cls.Puzzle, 'Puzzle')],
      [cell2('Burrata with peaches', 'Starters'), '42', '$588.00', '1.2%', '—', '—', pill('muted', 'No recipe')],
      [cell2('Caprese salad', 'Starters'), '18', '$234.00', '0.5%', '$5.60', '56.9%', pill(cls.Dog, 'Dog')],
    ],
  )}</div>
<div class="card pad" style="align-self:start"><div class="h2" style="margin-bottom:6px">Menu engineering</div><div class="sub" style="margin-bottom:14px">Popularity (mix against the average) and margin (against the average margin)</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
${[['Puzzle', 'warning', 9, 'High margin, sold less'], ['Star', 'success', 21, 'High margin, popular'], ['Dog', 'danger', 14, 'Low margin, sold less'], ['Plowhorse', 'info', 18, 'Low margin, popular']]
  .map(([n, t, c, d]) => `<div style="padding:12px;border-radius:10px;background:var(--${t}-soft)"><div class="semi" style="color:var(--${t})">${n}</div><div style="font-size:24px;font-weight:600" class="num">${c}</div><div class="sub">${d}</div></div>`)
  .join('')}
</div><div class="sub" style="margin-top:12px">Items without a recipe are not classed. Costs come from the recipes in force today.</div></div>
</div>`,
});

// ─── 4. Sales by staff (slice 2) ────────────────────────────────────────────
boards['sales-by-staff'] = hq({
  active: 'Reports',
  crumb: 'Reports',
  title: 'Sales by staff',
  actions: `${btn('Camden High St', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(SALES_TABS, 'By staff')}
<div class="row" style="justify-content:space-between">${range('Last 7 days')}<span class="muted">15 Dec to 21 Dec · by who opened the order; tips by who took the payment</span></div>
<div class="card" style="overflow:hidden">${table(
    [['Staff'], ['Orders', 'r'], ['Covers', 'r'], ['Net sales', 'r'], ['Average order', 'r'], ['Tips', 'r'], ['Voids', 'r'], ['Refunds', 'r']],
    [
      ['Marco Rossi', '148', '296', '$5,624.40', '$38.00', '$842.10', '3 · $41.50', '1 · $18.00'],
      ['Giulia Bianchi', '131', '270', '$5,108.90', '$39.00', '$790.35', '1 · $12.00', '—'],
      ['Sam Okafor', '97', '171', '$3,268.90', '$33.70', '$455.80', '5 · $66.75', '2 · $34.20'],
      ['Ana Costa', '41', '64', '$1,488.30', '$36.30', '$190.00', '—', '—'],
      ['<span class="semi">Total</span>', '<span class="semi">417</span>', '<span class="semi">801</span>', '<span class="semi">$15,490.50</span>', '<span class="semi">$37.15</span>', '<span class="semi">$2,278.25</span>', '<span class="semi">9 · $120.25</span>', '<span class="semi">3 · $52.20</span>'],
    ],
  )}</div>
<div class="note info">${icon('info', 16, 'var(--info)')}Voids are sent items taken off an open bill (with the approving manager on the Voids & refunds report); refunds are money given back after payment.</div>`,
});

// ─── 5. Operations: kitchen times (slice 3) ─────────────────────────────────
boards['kitchen-times'] = hq({
  active: 'Reports',
  crumb: 'Reports · Operations',
  title: 'Kitchen times',
  actions: `${btn('Camden High St', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(OPS_TABS, 'Kitchen times')}
<div class="row" style="justify-content:space-between">${range('Last 7 days')}<span class="muted">Sent to bumped, per ticket · warning from 10 min, late from 15 min</span></div>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Tickets', '1,184', '7 days · 3 stations')}
${tile('Average ticket', '8 min 40 s', `${green('−0:35')} vs previous 7 days`)}
${tile('90th percentile', '14 min 10 s', 'Nine in ten were faster')}
${tile('Late (15 min +)', '6.2%', '73 tickets · Friday dinner most')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 372px;gap:16px">
<div class="card" style="overflow:hidden;align-self:start">${table(
    [['Station'], ['Tickets', 'r'], ['Average', 'r'], ['90th pct', 'r'], ['Late', 'r'], ['Slowest hour', 'r']],
    [
      ['Pizza oven', '512', '7 min 50 s', '12 min 30 s', '3.1%', 'Fri 8 pm'],
      ['Pasta & grill', '401', '10 min 20 s', '16 min 40 s', '11.7%', 'Sat 8 pm'],
      ['Bar', '271', '4 min 05 s', '7 min 10 s', '0.4%', 'Fri 9 pm'],
    ],
  )}</div>
<div class="card pad"><div class="row" style="justify-content:space-between;margin-bottom:8px"><span class="h2">Average by hour</span><span class="sub">minutes</span></div>
${bars({ values: [6, 7, 8, 7, 6, 6, 8, 10, 12, 11, 8], labels: ['11a', '', '1p', '', '3p', '', '5p', '', '7p', '', '9p'], hi: 8, w: 330, h: 170 })}</div>
</div>
<div class="card" style="overflow:hidden">${table(
    [['Covers & table turns'], ['Covers', 'r'], ['Orders with a table', 'r'], ['Covers per order', 'r'], ['Average time at table', 'r'], ['Turns per table / day', 'r']],
    [['Last 7 days', '2,486', '1,104', '2.3', '1 h 12 min', '3.4']],
  )}</div>`,
});

// ─── 6. Voids & refunds (slice 3) ───────────────────────────────────────────
boards['voids-refunds'] = hq({
  active: 'Reports',
  crumb: 'Reports · Operations',
  title: 'Voids & refunds',
  actions: `${btn('Camden High St', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(OPS_TABS, 'Voids & refunds')}
<div class="row" style="justify-content:space-between">${range('Last 7 days')}${filter(['All', 'Voids', 'Refunds'], 'All')}</div>
<div class="tiles" style="grid-template-columns:repeat(3,1fr)">
${tile('Voids', '9 · $120.25', 'Sent items taken off open bills')}
${tile('Refunds', '3 · $52.20', 'Given back after payment, tax included')}
${tile('Approved by a manager', '7 of 12', 'The rest by staff allowed to do it')}
</div>
<div class="card" style="overflow:hidden">${table(
    [['When'], ['Order'], ['What'], ['Amount', 'r'], ['Reason'], ['By'], ['Approved by'], ['']],
    [
      ['Sat 20 Dec 9:14 pm', '#412', 'Diavola × 1', '$19.59', 'Sent to the wrong table', 'Sam Okafor', 'Ana Costa', pill('warning', 'Void')],
      ['Sat 20 Dec 8:02 pm', '#377', 'Carbonara × 1', '$20.68', 'Guest complaint: cold', 'Marco Rossi', 'Ana Costa', pill('danger', 'Refund')],
      ['Fri 19 Dec 7:48 pm', '#301', 'Negroni × 2', '$30.47', 'Rang twice', 'Sam Okafor', '—', pill('warning', 'Void')],
      ['Thu 18 Dec 1:20 pm', '#214', 'Margherita × 1', '$16.32', 'Guest left before it came', 'Giulia Bianchi', 'Ana Costa', pill('warning', 'Void')],
      ['Wed 17 Dec 12:41 pm', '#168', 'Whole bill', '$31.52', 'Charged twice on card', 'Marco Rossi', 'Ana Costa', pill('danger', 'Refund')],
    ],
  )}</div>`,
});

// ─── 7. General ledger (slice 4) ────────────────────────────────────────────
boards['general-ledger'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'General ledger',
  actions: `${btn('1010 Card clearing', '', 'down')}${btn('All locations', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(FIN_TABS, 'General ledger')}
<div class="row" style="justify-content:space-between">${filter(['This month', 'Last month', 'This year', 'Custom…'], 'This month')}<span class="muted">1010 Card clearing · asset · normal balance debit</span></div>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Opening balance', '$2,804.10', '30 Nov 2026')}
${tile('Debits', '$40,912.30', '512 entries')}
${tile('Credits', '$40,304.30', '14 payouts and 9 refunds')}
${tile('Closing balance', '$3,412.10', 'Card sales not paid out yet')}
</div>
<div class="card" style="overflow:hidden;flex:1;min-height:0">${table(
    [['Date'], ['Entry'], ['Source'], ['Description'], ['Location'], ['Debit', 'r'], ['Credit', 'r'], ['Balance', 'r']],
    [
      ['', '', '', '<span class="semi">Opening balance</span>', '', '', '', '<span class="semi">$2,804.10</span>'],
      ['21 Dec', 'JE-20412', pill('muted', 'Sale'), 'Order #431', 'Camden High St', '$64.20', '', '$3,412.10'],
      ['21 Dec', 'JE-20409', pill('muted', 'Sale'), 'Order #428', 'Camden High St', '$41.85', '', '$3,347.90'],
      ['20 Dec', 'JE-20377', pill('info', 'Card payout'), 'Payout 18–19 Dec, fees $61.40', 'Camden High St', '', '$2,794.60', '$3,306.05'],
      ['20 Dec', 'JE-20361', pill('danger', 'Refund'), 'Order #377, guest complaint', 'Camden High St', '', '$20.68', '$6,100.65'],
      ['20 Dec', 'JE-20350', pill('muted', 'Sale'), 'Order #412', 'Camden High St', '$88.10', '', '$6,121.33'],
      ['19 Dec', 'JE-20302', pill('muted', 'Sale'), 'Order #301', 'Camden High St', '$102.40', '', '$6,033.23'],
    ],
  )}</div>`,
});

// ─── 8. Trial balance (slice 4) ─────────────────────────────────────────────
boards['trial-balance'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'Trial balance',
  actions: `${btn('As of 21 Dec 2026', '', 'down')}${btn('All locations', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${tabs(FIN_TABS, 'Trial balance')}
<div class="row" style="justify-content:space-between"><span class="muted">Nonna's Kitchen · every posted entry up to 21 Dec 2026</span>${pill('success', 'Balanced: debits = credits')}</div>
<div class="card" style="overflow:hidden;flex:1;min-height:0">${table(
    [['Code'], ['Account'], ['Type'], ['Debit', 'r'], ['Credit', 'r']],
    [
      ['1000', 'Cash on hand', 'Asset', '$1,240.00', ''],
      ['1010', 'Card clearing', 'Asset', '$3,412.10', ''],
      ['1020', 'Cash in transit', 'Asset', '$1,820.00', ''],
      ['1100', 'Bank checking account', 'Asset', '$84,602.45', ''],
      ['1200', 'Inventory - food', 'Asset', '$9,418.30', ''],
      ['2100', 'Sales tax payable', 'Liability', '', '$4,278.67'],
      ['2200', 'Tips payable', 'Liability', '', '$2,410.30'],
      ['2300', 'Accounts payable', 'Liability', '', '$6,904.12'],
      ['3000', 'Owner’s equity', 'Equity', '', '$40,000.00'],
      ['4000', 'Food sales', 'Revenue', '', '$37,413.30'],
      ['5000', 'Cost of sales - food', 'Expense', '$10,742.80', ''],
      ['6300', 'Cleaning and supplies', 'Expense', '$412.20', ''],
      ['', '<span class="semi">Total</span>', '', '<span class="semi">$111,647.85</span>', '<span class="semi">$111,647.85</span>'],
    ],
  )}</div>`,
});

// ─── 9. Manual journal entry with a second approver (slice 5) ───────────────
const line = (acct, loc, memo, dr, cr) => [acct, loc, memo, dr, cr];
boards['manual-entry'] = hq({
  active: 'Finance',
  crumb: 'Finance · Journal',
  title: 'Manual entry JE-20418',
  actions: `${btn('Reject', '')}${btn('Approve and post', 'p', 'check')}`,
  body: `
<div class="row" style="justify-content:space-between"><div class="row">${pill('warning', 'Waiting for a second approver')}<span class="muted">Typed by Ana Costa · 21 Dec 2026 10:12 am</span></div><span class="muted">Entry date 21 Dec 2026 · open period</span></div>
<div class="note warning">${icon('warn', 16, 'var(--warning)')}<div><strong>Over $500.</strong> Someone with finance approval other than Ana Costa must approve it before it posts. Nothing is in the books until then.</div></div>
<div class="card" style="overflow:hidden">${table(
    [['Account'], ['Location'], ['Memo'], ['Debit', 'r'], ['Credit', 'r']],
    [
      line('6500 Rent', 'Head office', 'December office rent', '$1,800.00', ''),
      line('6600 Insurance', 'Head office', 'Liability insurance, December', '$650.00', ''),
      line('1100 Bank checking account', 'Head office', 'Paid by bank transfer', '', '$2,450.00'),
      ['', '', '<span class="semi">Total</span>', '<span class="semi">$2,450.00</span>', '<span class="semi">$2,450.00</span>'],
    ],
  )}</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
<div class="card pad"><div class="h2" style="margin-bottom:10px">Description</div><div>December rent and insurance for the head office (invoice R-1218, policy 44-0921).</div></div>
<div class="card pad"><div class="h2" style="margin-bottom:10px">Rules</div><div class="kv"><span class="muted">Balanced</span>${ok('Yes')}<span class="muted">System accounts (inventory, tips, clearing)</span>${ok('Not used')}<span class="muted">Period</span>${ok('December is open')}<span class="muted">Second approver over $500</span>${warnRow('Needed')}</div></div>
</div>
<div class="sub">Posted entries are never edited: a mistake is put right with <a href="#">Reverse</a>, which posts the opposite entry.</div>`,
});

// ─── 10. Bank and card payouts (slice 7) ────────────────────────────────────
boards['bank-payouts'] =
  hq({
    active: 'Finance',
    crumb: 'Finance',
    title: 'Bank & payouts',
    actions: `${btn('Record cash deposit', '')}${btn('Record card payout', 'p', 'plus')}`,
    body: `
${tabs(MONEY_TABS, 'Bank & payouts')}
<div class="tiles" style="grid-template-columns:repeat(3,1fr)">
${tile('Card sales not paid out', '$3,412.10', '1010 Card clearing · 2 trading days')}
${tile('Cash not deposited', '$1,820.00', '1020 Cash in transit · 3 closed drawers')}
${tile('Card fees this month', '$612.40', '6400 · 1.50% of card sales')}
</div>
<div class="card" style="overflow:hidden">${table(
      [['Paid out'], ['Covers'], ['Card sales', 'r'], ['Fees', 'r'], ['To the bank', 'r'], ['Recorded by']],
      [
        ['20 Dec', '18–19 Dec', '$2,856.00', '$61.40', '$2,794.60', 'Ana Costa'],
        ['18 Dec', '16–17 Dec', '$3,102.10', '$66.70', '$3,035.40', 'Ana Costa'],
      ],
    )}</div>`,
  }).replace(
    '</div></div>\n</body>',
    `${modal({
      title: 'Record card payout',
      sub: 'From the processor’s payout email or bank statement. A file import can come later.',
      body: `<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">${field('Card sales from', input('20 Dec 2026'))}${field('to', input('21 Dec 2026'))}</div>
${field('Card sales paid out', input('$3,412.10'), 'Card clearing holds $3,412.10 for those days')}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">${field('Processor fees', input('$73.36'))}${field('Paid to the bank', input('<span class="semi">$3,338.74</span>', 'background:var(--muted)'))}</div>
${field('Reference (optional)', input('Payout PO-88213'))}
<div class="note info">Posts: Bank +$3,338.74 · Card fees +$73.36 · Card clearing −$3,412.10</div>`,
      footer: `${btn('Cancel')}${btn('Record payout', 'p')}`,
    })}</div></div>\n</body>`,
  );

// ─── 11. Sales tax (slice 7) ────────────────────────────────────────────────
boards['sales-tax'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'Sales tax',
  actions: `${btn('November 2026', '', 'down')}${btn('Export CSV', '')}${btn('Record payment', 'p')}`,
  body: `
${tabs(MONEY_TABS, 'Sales tax')}
<div class="tiles" style="grid-template-columns:repeat(3,1fr)">
${tile('Tax collected', '$6,512.48', 'November · all locations')}
${tile('Given back on refunds', '−$41.90', '7 refunds')}
${tile('Due for November', '$6,470.58', 'Not paid yet · 2100 Sales tax payable')}
</div>
<div class="card" style="overflow:hidden">${table(
    [['Rate'], ['Location'], ['Taxable sales', 'r'], ['Tax collected', 'r'], ['Refunded', 'r'], ['Net tax', 'r']],
    [
      ['Sales tax 8.875%', 'Camden High St', '$61,204.10', '$5,431.86', '−$33.10', '$5,398.76'],
      ['Sales tax 8.875%', 'Brooklyn Heights', '$11,402.00', '$1,011.93', '−$8.80', '$1,003.13'],
      ['Prepared food 0%', 'Camden High St', '$2,140.00', '$0.00', '$0.00', '$0.00'],
      ['Takeaway bags 7.0%', 'Camden High St', '$981.30', '$68.69', '$0.00', '$68.69'],
      ['', '<span class="semi">Total</span>', '<span class="semi">$75,727.40</span>', '<span class="semi">$6,512.48</span>', '<span class="semi">−$41.90</span>', '<span class="semi">$6,470.58</span>'],
    ],
  )}</div>
<div class="card" style="overflow:hidden">${table(
    [['Payments recorded'], ['Period'], ['Amount', 'r'], ['Paid from'], ['By']],
    [['14 Nov 2026', 'October 2026', '$6,208.11', '1100 Bank checking account', 'Ana Costa']],
  )}</div>`,
});

// ─── 12. Tips (slice 7) ─────────────────────────────────────────────────────
boards['tips-payout'] =
  hq({
    active: 'Finance',
    crumb: 'Finance',
    title: 'Tips',
    actions: `${btn('Camden High St', '', 'down')}${btn('Pay out tips', 'p')}`,
    body: `
${tabs(MONEY_TABS, 'Tips')}
<div class="tiles" style="grid-template-columns:repeat(3,1fr)">
${tile('Tips held', '$2,410.30', '2200 Tips payable · Camden High St')}
${tile('Earned this week', '$2,278.25', 'Card $2,104.50 · cash $173.75')}
${tile('Paid out this week', '$1,950.00', 'From the drawer')}
</div>
<div class="card" style="overflow:hidden">${table(
      [['Staff'], ['Earned', 'r'], ['Paid out', 'r'], ['Owed', 'r'], ['Last paid']],
      [
        ['Marco Rossi', '$842.10', '$700.00', '$142.10', 'Fri 19 Dec'],
        ['Giulia Bianchi', '$790.35', '$650.00', '$140.35', 'Fri 19 Dec'],
        ['Sam Okafor', '$455.80', '$400.00', '$55.80', 'Fri 19 Dec'],
        ['Ana Costa', '$190.00', '$200.00', '−$10.00', 'Fri 19 Dec'],
      ],
    )}</div>
<div class="sub">Tips belong to the person who took the payment. No pooling yet; payroll payouts come with HR.</div>`,
  }).replace(
    '</div></div>\n</body>',
    `${modal({
      title: 'Pay out tips',
      sub: 'Cash from the open drawer at Camden High St. It shows as a paid-out on the drawer count.',
      body: `${field('Staff member', select('Marco Rossi · owed $142.10'))}
${field('Amount', input('$142.10'))}
<div class="note info">Posts: Tips payable −$142.10 · Cash on hand −$142.10 (not an expense: the tips were never ours)</div>`,
      footer: `${btn('Cancel')}${btn('Pay $142.10 from the drawer', 'p')}`,
      w: 480,
    })}</div></div>\n</body>`,
  );

// ─── 13. Month end: close and export (slice 8) ──────────────────────────────
boards['month-end'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'Month end: November 2026',
  actions: `${btn('Export for QuickBooks Online', '')}${btn('Export CSV', '')}${btn('Lock November', 'p', 'lock')}`,
  body: `
${tabs(MONEY_TABS, 'Month end')}
<div style="display:grid;grid-template-columns:minmax(0,1fr) 420px;gap:16px;flex:1;min-height:0">
<div style="display:flex;flex-direction:column;gap:16px">
${card(
  'Before you lock',
  '<span class="sub">5 of 7 done</span>',
  `<div class="pad" style="display:flex;flex-direction:column;gap:12px">
${ok('Every drawer is closed (62 shifts)')}
${ok('Trial balance is balanced')}
${ok('Stock matches the books (checked 12 min ago)')}
${ok('Regular count posted on 30 Nov')}
${ok('Cash deposited: cash in transit is $0.00')}
${warnRow('Card payouts: 29 and 30 Nov not recorded ($2,140.80 in card clearing)')}
${warnRow('Sales tax for November not paid yet ($6,470.58)')}
<div class="sub">Warnings do not stop the lock; they are listed on the month-end report.</div></div>`,
)}
${card(
  'Posted after close',
  '<span class="sub">late offline sales, posted on the next open day</span>',
  table(
    [['Sale'], ['Belongs to'], ['Posted on'], ['Net', 'r'], ['']],
    [['Order #2291 · Brooklyn Heights', '31 Oct 2026', '1 Nov 2026', '$48.20', '<a href="#">Open sale</a>']],
  ),
)}
</div>
<div class="card pad" style="align-self:start"><div class="h2" style="margin-bottom:12px">November in short</div>
<div class="kv"><span class="muted">Net sales</span><span class="num">$218,430.00</span><span class="muted">Gross profit</span><span class="num">$161,746.24</span><span class="muted">Net operating profit</span><span class="num">$66,683.54</span><span class="muted">Entries</span><span class="num">7,214</span><span class="muted">Fiscal year</span><span>Jan–Dec 2026</span></div>
<div class="sep" style="margin:14px 0"></div>
<div class="sub">Locking stops anything posting on or before 30 Nov. A sale that arrives late from a Relay posts on the first open day, linked to its sale, and appears above. Unlocking needs the Finance close permission and is recorded.</div></div>
</div>`,
});

// ─── 14. Schedule a report (slice 8) ────────────────────────────────────────
boards['schedule-report'] = hq({ active: 'Reports', crumb: 'Reports', title: 'Reports', body: hubBody }).replace(
  '</div></div>\n</body>',
  `${modal({
    title: 'Schedule a report',
    sub: 'Sent by email as a CSV with a link to the report in HQ.',
    body: `${field('Report', select('Sales summary · Camden High St'))}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">${field('How often', select('Every day'))}${field('At', select('11:30 pm'))}</div>
${field('Covering', select('That trading day'))}
${field('Send to', `<div class="input" style="height:auto;min-height:40px;flex-wrap:wrap;padding:6px 8px;gap:6px">${['Abdalle M.', 'Ana Costa', 'Marco Rossi'].map((n) => `<span class="pill muted" style="padding:0 8px">${n} ✕</span>`).join('')}</div>`, 'Only people in your organisation. Each gets the report only if their role may see it.')}`,
    footer: `${btn('Cancel')}${btn('Save schedule', 'p')}`,
  })}</div></div>\n</body>`,
);
