// The phase 9 boards, slice 7 (docs/phase-9-plan.md §10): fixed assets. Names and amounts are made up.
import { bold, btn, card, cell2, choice, field, files, hq, input, link, modal, muted, pill, rows, select, table, tile } from './lib.mjs';

export const boards = {};
const tiles = (...t) => `<div class="tiles" style="display:grid;grid-template-columns:repeat(${t.length},1fr);gap:16px">${t.join('')}</div>`;
const note = (tone, label, t, side = '') =>
  `<div class="card pad row" style="gap:10px;background:var(--${tone}-soft);border-color:transparent;justify-content:space-between"><span class="row" style="gap:10px">${pill(tone, label)}<span>${t}</span></span>${side}</div>`;
const pair = (...f) => `<div style="display:grid;grid-template-columns:repeat(${f.length},1fr);gap:16px">${f.join('')}</div>`;

// ─── the register ────────────────────────────────────────────────────────────
const register = (over = '') =>
  hq({
    active: 'Finance',
    h: 1000,
    crumb: 'Finance',
    title: 'Fixed assets',
    actions: `${files}${btn('Add an asset…', 'p')}`,
    body: `
<div class="row" style="gap:10px">${select('As of Dec 29, 2026')}${select('All venues')}${muted('What the business owns, and what is left of its value.')}</div>
${tiles(tile('Cost', '$13,400.00', '4 assets'), tile('Lost in value', '$1,491.66', 'Since they were bought'), tile('Left', '$11,908.34', 'Cost less what was lost'), tile('In December', '$291.66', 'Posts on Dec 31'))}
${note('success', 'Matches', 'The $11,908.34 equals <span class="num">1500 Equipment and furniture</span> $13,400.00 less <span class="num">1590 Accumulated depreciation</span> $1,491.66.')}
${card(
  'Not in the register yet',
  'These are on account 1500, but no asset stands for them. Nothing is posted when you add them.',
  table(
    [['Day'], ['What'], ['From'], ['Amount', 'r'], ['', 'r']],
    [['Dec 22', cell2('Dishwasher', 'Line 1'), cell2(link('Kitchen Direct · KD-5510'), 'Supplier bill'), '$2,200.00', btn('Add it…')]],
  ),
)}
${card(
  'Assets',
  '',
  table(
    [['Asset'], ['Venue'], ['On the books'], ['Months'], ['Cost', 'r'], ['Lost', 'r'], ['Left', 'r']],
    [
      [cell2(link('Espresso machine'), 'Equipment'), 'Camden High St', 'Dec 3, 2026', '0 of 60', '$6,000.00', '$0.00', '$6,000.00'],
      [cell2(link('Oven'), 'Equipment'), 'Camden High St', 'Oct 6, 2026', '2 of 40', '$4,000.00', '$200.00', '$3,800.00'],
      [cell2(link('Delivery van'), 'Vehicle'), 'Shoreditch', 'Nov 1, 2026', '1 of 24', '$3,000.00', '$1,291.66', '$1,708.34'],
      [cell2(link('Painting, main room'), 'Furniture · keeps its value'), 'Camden High St', 'Nov 1, 2026', '–', '$400.00', '$0.00', '$400.00'],
      bold(['4 assets', '', '', '', '$13,400.00', '$1,491.66', '$11,908.34']),
    ],
  ),
)}
<div class="row" style="gap:16px">${link('Sold, scrapped and undone (3)')}</div>${over}`,
  });
boards['fixed-assets'] = register().replace('equals <span class="num">1500 Equipment and furniture</span> $13,400.00', 'and the $2,200.00 not in it yet equal <span class="num">1500 Equipment and furniture</span> $15,600.00');

// ─── adding one ──────────────────────────────────────────────────────────────
boards['fixed-asset-add'] = hq({
  active: 'Finance',
  h: 1320,
  crumb: 'Finance · Fixed assets',
  title: 'Add an asset',
  body: `
<div style="max-width:980px;display:flex;flex-direction:column;gap:16px">
${card(
  'How is it in the books today?',
  'So that it is never booked twice.',
  `<div class="pad" style="padding-top:0;display:flex;flex-direction:column;gap:8px">
${choice({ name: 'It is on account 1500 already', sub: 'From a supplier bill, or typed by hand. Nothing is posted.' })}
${choice({ name: 'It was entered as an expense', sub: 'It moves from that expense to 1500. No money moves.', on: true })}
${choice({ name: 'Not at all: it was paid from the bank', sub: 'Posts the purchase: 1500 against 1100 Bank checking account.' })}
${choice({ name: 'Not at all: we owned it before Tably', sub: 'Posts what it is worth now, against 3900 Opening Balance Equity.' })}
${field('Which expense?', select('Oct 6 · Kitchen Direct · KD-5102, line 1 · 6520 Repairs and maintenance · $4,000.00'), 'Supplier bills, expenses and entries typed by hand. $4,000.00 of it is left to take.')}
<div>${link('It was bought on a supplier bill that is not entered yet?')} ${muted('Enter the bill first, with a line on 1500 Equipment and furniture.')}</div></div>`,
)}
${card(
  'The asset',
  '',
  `<div class="pad" style="padding-top:0;display:flex;flex-direction:column;gap:12px">
${pair(field('Name', input('Oven')), field('Kind', select('Equipment')), field('Venue', select('Camden High St')))}
${pair(field('Cost', input('4,000.00')), field('Value at the end', input('0.00'), 'What it is still worth after those months'), field('Months it is used', input('40'), 'Leave empty if it keeps its value'))}
${pair(field('Day it moves in the books', input('Oct 6, 2026')), field('First month', select('October 2026'), 'Counts in full'), field('Note', input('Serial KX-20881')))}</div>`,
)}
${card(
  'What this posts',
  '',
  table(
    [['Day'], ['What'], ['Debit'], ['Credit'], ['Amount', 'r']],
    [
      ['Oct 6', 'Moved from the expense', '1500 Equipment and furniture', '6520 Repairs and maintenance', '$4,000.00'],
      ['Oct 31', 'October', '6700 Depreciation', '1590 Accumulated depreciation', '$100.00'],
      ['Nov 30', 'November', '6700 Depreciation', '1590 Accumulated depreciation', '$100.00'],
      [muted('Then'), muted('each month on its last day, until January 2030'), '', '', muted('$100.00')],
    ],
  ),
)}
<div class="row" style="justify-content:flex-end;gap:8px">${btn('Cancel')}${btn('Add the oven', 'p')}</div></div>`,
});

// ─── one asset ───────────────────────────────────────────────────────────────
const asset = (over = '') =>
  hq({
    active: 'Finance',
    h: 1000,
    crumb: 'Finance · Fixed assets',
    title: 'Espresso machine',
    actions: `${btn('Edit…')}${btn('Undo…')}${btn('Sold or scrapped…', 'p')}`,
    body: `
${muted('Equipment · Camden High St · Serial LM-4471. Seen on March 10, 2027.')}
${tiles(tile('Cost', '$6,000.00', 'On the books since Dec 3, 2026'), tile('Lost in value', '$274.98', '3 of 60 months'), tile('Left', '$5,725.02', '$500.00 at the end'), tile('Each month', '$91.66', 'The last one $92.06, in November 2031'))}
<div style="display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:16px;align-items:start">
${card(
  'What it posted',
  '',
  table(
    [['Day'], ['What'], ['Entry'], ['Amount', 'r'], ['Left', 'r']],
    [
      ['Feb 28, 2027', 'February', link('JE-002711'), '−$91.66', '$5,725.02'],
      ['Jan 31, 2027', 'January', link('JE-002502'), '−$91.66', '$5,816.68'],
      ['Dec 31, 2026', 'December', link('JE-002340'), '−$91.66', '$5,908.34'],
      ['Dec 3, 2026', 'Paid from the bank', link('JE-002104'), '$6,000.00', '$6,000.00'],
    ],
  ),
)}
${card(
  'Who did what',
  '',
  table(
    [['When'], ['Who'], ['What']],
    [
      ['Jan 8, 09:12', 'Priya Shah', 'Note: none → Serial LM-4471'],
      ['Dec 3, 16:40', 'Alex Morgan', 'Added, paid from the bank'],
    ],
  ),
)}</div>${over}`,
  });
boards['fixed-asset'] = asset();
boards['fixed-asset-sell'] = asset(
  modal({
    title: 'Sold or scrapped',
    sub: 'Espresso machine · $5,725.02 is left.',
    body: `${choice({ name: 'Sold', sub: '', on: true })}${choice({ name: 'Scrapped, lost or given away', sub: '' })}
${pair(field('Day', input('Mar 10, 2027')), field('Paid into the bank', input('5,000.00')))}${field('Why', input('Bigger machine'))}
${rows([['Left in the books', '$5,725.02'], ['Paid into the bank', '−$5,000.00'], ['Loss, on 6710', '$725.02', true]])}
${muted('March posts nothing any more. Sales tax on used equipment is not worked out here: ask your accountant.')}`,
    footer: `${btn('Cancel')}${btn('Record it as sold', 'p')}`,
  }),
);

// ─── a supplier bill with an equipment line ──────────────────────────────────
boards['supplier-bill-asset'] = hq({
  active: 'Purchasing',
  h: 760,
  crumb: 'Purchasing · Bills',
  title: 'Kitchen Direct · KD-5510',
  actions: `${btn('Credit note')}${btn('Pay', 'p')}`,
  body: `
${tiles(tile('Total', '$2,248.99', 'Bill of Dec 22, 2026'), tile('Paid', '$0.00', 'No payments'), tile('Credited', '$0.00', 'No credit notes'), tile('Still owed', '$2,248.99', 'Due Jan 21'))}
${card(
  'What was bought',
  '',
  table(
    [['#'], ['Description'], ['Account'], ['Tax', 'r'], ['Total', 'r'], ['Credited', 'r']],
    [
      ['1', cell2('Dishwasher', `Equipment · ${link('Add it to the fixed assets')}`), '1500 Equipment and furniture', '$179.33', '$2,200.00', '–'],
      ['2', 'Gloves, box of 100', '6300 Cleaning and supplies', '$3.99', '$48.99', '–'],
    ],
  ),
)}
${note('info', 'Booked once', 'The bill posts the dishwasher to 1500. Adding it to the fixed assets posts nothing more: only its months.')}`,
});
