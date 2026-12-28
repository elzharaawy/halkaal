// The phase 9 boards, slice 2 (docs/phase-9-plan.md §5): cash flow statement and balance transfer. Names and amounts are made up.
import { bold, btn, card, cell2, files, hq, link, muted, pill, select, table, tile } from './lib.mjs';

export const boards = {};
const tiles = (...t) => `<div class="tiles" style="display:grid;grid-template-columns:repeat(${t.length},1fr);gap:16px">${t.join('')}</div>`;
const note = (tone, label, t) => `<div class="card pad row" style="gap:10px;background:var(--${tone}-soft);border-color:transparent">${pill(tone, label)}<span>${t}</span></div>`;
const tabs = (on) =>
  `<div class="row" style="gap:20px;border-bottom:1px solid var(--border)">${['Chart of accounts', 'Journal', 'General ledger', 'Trial balance', 'Profit & loss', 'Balance sheet', 'Cash flow', 'Expenses', 'Bank, tax & tips'].map((t) => `<span style="padding:8px 2px;${t === on ? 'font-weight:600;color:var(--primary);border-bottom:2px solid var(--primary)' : ''}">${t}</span>`).join('')}</div>`;
const field = (label, body) => `<div style="display:grid;gap:4px"><span style="font-weight:500">${label}</span>${body}</div>`;

boards['cash-flow'] = hq({
  active: 'Finance',
  h: 1380,
  crumb: 'Finance',
  title: 'Cash flow',
  actions: `${select('All locations')}${files}`,
  body: `
${tabs('Cash flow')}
<div class="row" style="gap:10px">${select('This month')}${select('Cash accounts: all 5')}${muted('Dec 1 – Dec 28, 2026')}</div>
${tiles(tile('Opening cash', '$500.00', 'Dec 1'), tile('Cash in', '$1,217.76', 'Entries that raised cash'), tile('Cash out', '$32.90', 'Entries that lowered cash'), tile('Closing cash', '$1,684.86', 'Dec 28'))}
${note('success', 'Matches', 'Closing cash equals the cash accounts on the balance sheet: $1,684.86.')}
${card(
  'Statement',
  'Click a line for its entries. Moving money between cash accounts is not shown.',
  table(
    [['Line'], ['Dec 1 – Dec 28', 'r']],
    [
      ['Cash and bank', '$500.00'],
      ['Card payments not yet paid out', '$0.00'],
      bold(['Opening cash', '$500.00']),
      bold(['Operating', '']),
      [link('4000 Food sales'), '$200.00'],
      [link('2100 Sales tax payable'), '$17.76'],
      [link('Put on guests’ accounts'), '−$48.88'],
      [link('Paid by guests'), '$48.88'],
      [link('2300 Accounts payable'), '−$30.00'],
      [link('6400 Card processing fees'), '−$2.90'],
      bold(['Total operating', '$184.86']),
      bold(['Financing', '']),
      [link('3000 Owner’s equity'), '$1,000.00'],
      bold(['Total financing', '$1,000.00']),
      ['Cash and bank', '$1,684.86'],
      ['Card payments not yet paid out', '$0.00'],
      bold(['Closing cash', '$1,684.86']),
    ],
  ),
)}
${muted('$1,000.00 of the change is on entries of no venue: it shows under all locations only.')}`,
});

boards['cash-flow-line'] = hq({
  active: 'Finance',
  crumb: 'Finance · Cash flow',
  title: 'Cash flow: Accounts payable',
  actions: btn('Back to the statement'),
  body: `
<div class="row" style="gap:10px">${muted('Dec 1 – Dec 28, 2026 · all locations')}</div>
${tiles(tile('This line', '−$30.00', '1 entry'))}
${card(
  'Entries',
  'What each one did to cash on this line, and to all cash.',
  table(
    [['Day'], ['Entry'], ['What'], ['Where'], ['This line', 'r'], ['All cash', 'r']],
    [
      ['Dec 21', link('JE-000412'), cell2('Bill payment', 'Fresh Farms INV-2150'), 'Camden High St', '−$30.00', '−$30.00'],
      bold(['Total', '', '', '', '−$30.00', '']),
    ],
  ),
)}`,
});

const input = (t, w = 120) => `<span class="btn" style="justify-content:flex-end;width:${w}px;font-variant-numeric:tabular-nums">${t}</span>`;
boards['balance-transfer'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'Transfer balances',
  actions: '',
  body: `
${muted('Move what one or more accounts hold to another account of the same type. Card money, takings, tips, stock, bills and taxes have their own pages.')}
<div style="display:grid;grid-template-columns:1fr 440px;gap:24px;align-items:start">
<div style="display:grid;gap:16px">
${card('What to move', '', `<div class="pad" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px">${field('Kind', select('Assets'))}${field('Day', select('Dec 28, 2026'))}${field('For', select('The whole business'))}</div>`)}
${card(
  'From',
  'The whole balance, or a part of it.',
  table(
    [[''], ['Account'], ['Balance on the day', 'r'], ['Move', 'r']],
    [
      ['☑', '1110 Savings account', '$500.00', input('500.00')],
      ['☑', '1120 Petty cash', '$200.00', input('200.00')],
      ['☐', '1300 Deposits paid', '$1,200.00', ''],
    ],
  ),
)}
${card('To', '', `<div class="pad" style="display:grid;grid-template-columns:1fr 1fr;gap:16px">${field('Account', select('1100 Bank checking account · $3,100.00'))}${field('Why', select('Accounts closed at the bank'))}</div>`)}
</div>
${card(
  'What will post',
  'One entry of Dec 28, 2026.',
  `${table(
    [['Account'], ['Before', 'r'], ['After', 'r']],
    [
      ['1110 Savings account', '$500.00', '$0.00'],
      ['1120 Petty cash', '$200.00', '$0.00'],
      bold(['1100 Bank checking account', '$3,100.00', '$3,800.00']),
    ],
  )}<div class="pad" style="display:grid;gap:12px">${muted('Profit does not change. It can be changed or deleted from the journal.')}<div>${btn('Transfer $700.00', 'p')}</div></div>`,
)}
</div>`,
});

boards['account-cash-flow'] = hq({
  active: 'Finance',
  crumb: 'Finance',
  title: 'Chart of accounts',
  actions: btn('New account', 'p'),
  body: `
${tabs('Chart of accounts')}
<div style="display:grid;grid-template-columns:1fr 360px;gap:24px;align-items:start">
${card(
  'Assets',
  '',
  table(
    [['Account'], ['Type'], ['Balance', 'r']],
    [
      ['1000 Cash on hand', 'Asset', '$640.00'],
      ['1100 Bank checking account', 'Asset', '$3,100.00'],
      bold(['1110 Savings account', 'Asset', '$500.00']),
      ['1500 Kitchen equipment', 'Asset', '$8,000.00'],
    ],
  ),
)}
${card(
  '1110 · Savings account',
  'Asset · $500.00',
  `<div class="pad" style="display:grid;gap:14px">${field('Name', select('Savings account'))}${field('Report group', select('–'))}${field('In the cash flow', select('Counts as cash'))}${muted('Changes past statements too, never the books.')}<div>${btn('Save')}</div>${muted('Alex Morgan, Dec 12: cash flow from “Operating” to “Counts as cash”.')}</div>`,
)}
</div>`,
});
