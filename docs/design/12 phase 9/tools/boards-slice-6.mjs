// The phase 9 boards, slice 6 (docs/phase-9-plan.md §9): staff credit and credit transfers. Names and amounts are made up.
import { bold, btn, card, cell2, choice, field, files, hq, input, link, modal, muted, order, pill, rows, select, sheet, table, terminal, tile } from './lib.mjs';

export const boards = {};
const tiles = (...t) => `<div class="tiles" style="display:grid;grid-template-columns:repeat(${t.length},1fr);gap:16px">${t.join('')}</div>`;
const note = (tone, label, t) => `<div class="card pad row" style="gap:10px;background:var(--${tone}-soft);border-color:transparent">${pill(tone, label)}<span>${t}</span></div>`;
const right = (...b) => `<span class="row" style="justify-content:flex-end;gap:8px">${b.join('')}</span>`;

// ─── the accounts ────────────────────────────────────────────────────────────
boards['staff-credit'] = hq({
  active: 'Staff',
  h: 900,
  crumb: 'Staff',
  title: 'Staff credit',
  actions: `${btn('Settings…')}${btn('Open an account…', 'p')}`,
  body: `
<div class="muted">Staff put a bill on their own account and pay it back. A manager approves every bill, and nobody approves their own.</div>
${tiles(tile('Owed by staff', '$24.44', '2 people'), tile('Late', '$0.00', 'After 30 days'), tile('Paid back in December', '$30.00', '$30.00 of it from wages'), tile('Staff credit', 'On', 'Since Dec 1 · Alex Morgan'))}
${note('success', 'Matches', 'What staff owe equals the $24.44 on <span class="num">1060 Owed by staff</span>.')}
${note('info', 'Not at every venue', 'Shoreditch takes no bill on a staff account until the Relay there has version 0.1.11.')}
${card(
  'Accounts',
  '',
  table(
    [['Who'], ['Due next'], ['Last paid'], ['Limit', 'r'], ['Owes', 'r'], ['', 'r']],
    [
      [cell2(link('Marco Rossi'), 'Server'), 'Jan 24', 'Dec 28', '$100.00', '$14.44', ''],
      [cell2(link('Ana Costa'), 'Manager'), 'Jan 24', '–', '$150.00', '$10.00', ''],
      [cell2(link('Priya Shah'), 'Kitchen'), '–', 'Nov 30', '$100.00', '$0.00', pill('warning', 'On hold')],
      [cell2(link('Tom Becker'), 'Left on Dec 12'), '–', 'Dec 12', '$100.00', '$0.00', pill('neutral', 'Closed')],
    ],
  ),
)}`,
});

const account = (over = '', h = 960) =>
  hq({
    active: 'Staff',
    h,
    crumb: 'Staff · Staff credit',
    title: 'Marco Rossi',
    actions: `${btn('Limit…')}${btn('Put on hold…')}${btn('Move debt…')}${btn('Write off…')}${btn('Record a repayment', 'p')}`,
    body: `
${tiles(tile('Owes', '$14.44', 'Due Jan 24'), tile('Limit', '$100.00', 'Due after 30 days'), tile('Opened', 'Dec 1', 'By Alex Morgan'))}
${card(
  'Bills',
  'The oldest is paid first.',
  table(
    [['Day'], ['Bill'], ['Approved by'], ['Due'], ['Charged', 'r'], ['Left', 'r']],
    [
      ['Dec 25', cell2(link('#10391'), 'Camden High St'), 'Ana Costa', 'Jan 24', '$32.66', '$14.44'],
      ['Dec 18', cell2(link('#10204'), 'Camden High St'), 'Ana Costa', 'Jan 17', '$21.78', '$0.00'],
    ],
  ),
)}
${card(
  'Repayments, transfers and write-offs',
  '',
  table(
    [['Day'], ['What'], ['By'], ['Amount', 'r'], ['', 'r']],
    [
      ['Dec 29', cell2('Moved to Ana Costa', '“She ordered half of it”'), cell2('Alex Morgan', 'Asked by Sam Lee'), '−$10.00', link('Undo…')],
      ['Dec 28', cell2('From wages', 'Pay run Dec 14 – Dec 27'), 'Alex Morgan', '−$30.00', link('Undo…')],
    ],
  ),
)}
${card('Changes', '', table([['When'], ['Who'], ['What']], [['Dec 1, 10:12', 'Alex Morgan', 'Opened: limit $100.00, due after 30 days']]))}${over}`,
  });
boards['staff-account'] = account();
boards['staff-credit-wages'] = account(
  modal({
    title: 'Record a repayment',
    sub: 'Marco Rossi owes $54.44.',
    body: `${field('How', select('From wages'))}${field('Pay run', select('Dec 14 – Dec 27, paid Dec 28 · $40.00 taken off'))}${field('How much of it was for this debt', input('30.00'))}
${rows([['Owes now', '$54.44'], ['From wages', '−$30.00'], ['Still owes', '$24.44', true]])}
${muted('Your payroll provider took this off the pay. Tably only books it: 2420 Payroll deductions payable $30.00, against 1060 Owed by staff. It never decides what may be taken off wages.')}`,
    footer: `${btn('Cancel')}${btn('Record $30.00', 'p')}`,
  }),
);

// ─── transfers ───────────────────────────────────────────────────────────────
boards['credit-transfer-ask'] = hq({
  active: 'CRM',
  crumb: 'Customers',
  title: 'Dana Whitfield',
  actions: `${btn('Statement')}${btn('Move debt…')}${btn('Write off…')}${btn('Record a payment', 'p')}`,
  body: `${tiles(tile('Owes', '$64.44', '$20.00 of it late'), tile('Limit', '$300.00', 'Due after 14 days'), tile('Visits', '18', 'Last on Dec 4'))}${modal({
    title: 'Ask to move a debt',
    sub: 'Dana Whitfield owes $64.44.',
    body: `${field('To', select('Bright Dental Ltd · owes $120.00 of $500.00'))}${field('Amount', input('44.44'))}${field('Why', input('It was a company lunch'))}
${rows([['Dana Whitfield will owe', '$20.00'], ['Bright Dental Ltd will owe', '$164.44'], ['Owed by both, as now', '$184.44', true]])}
${muted('Nothing changes yet. An owner who is neither of them has to agree. What is moved stays due on Dec 18.')}`,
    footer: `${btn('Cancel')}${btn('Ask', 'p')}`,
  })}`,
});

boards['credit-transfers'] = hq({
  active: 'Reports',
  h: 960,
  crumb: 'Reports · Finance',
  title: 'Credit transfers',
  actions: files,
  body: `
<div class="row" style="gap:10px">${select('This month')}${muted('Dec 1 – Dec 29, 2026 · all locations')}</div>
${tiles(tile('Moved between customers', '$35.00', '1 transfer'), tile('Moved between staff', '$10.00', '1 transfer'), tile('Undone', '$15.00', '1 transfer'), tile('Waiting', '$44.44', '1 request'))}
${note('info', 'The total stays', 'A transfer changes who owes, never how much is owed: account 1050 and account 1060 are what they were.')}
${card(
  'Waiting for a second person',
  '',
  table(
    [['Asked'], ['From'], ['To'], ['Reason'], ['Asked by'], ['Amount', 'r'], ['', 'r']],
    [['Dec 29, 11:20', cell2(link('Dana Whitfield'), 'Owes $64.44'), cell2(link('Bright Dental Ltd'), 'Owes $120.00 of $500.00'), 'It was a company lunch', 'Ana Costa', '$44.44', right(btn('Turn down…'), btn('Agree…', 'p'))]],
  ),
)}
${card(
  'Moved',
  'Each on its day in the books.',
  table(
    [['Day'], ['From'], ['To'], ['Reason'], ['Asked by'], ['Agreed by'], ['Entry'], ['Amount', 'r']],
    [
      ['Dec 29', cell2('Marco Rossi', 'Staff'), cell2('Ana Costa', 'Staff'), 'She ordered half of it', 'Sam Lee', 'Alex Morgan', link('JE-000451'), '$10.00'],
      ['Dec 11', link('Lena Ortiz'), link('Marc Duval'), 'Paid for the table', 'Ana Costa', cell2('Alex Morgan', 'Undone: wrong person'), link('JE-000402'), '−$15.00'],
      ['Dec 10', link('Lena Ortiz'), link('Marc Duval'), 'Paid for the table', 'Ana Costa', 'Alex Morgan', link('JE-000398'), '$15.00'],
      ['Dec 4', link('Dana Whitfield'), link('Lena Ortiz'), 'Shared birthday bill', 'Ana Costa', 'Alex Morgan', link('JE-000380'), '$35.00'],
    ],
  ),
)}`,
});

boards['staff-credit-report'] = hq({
  active: 'Reports',
  h: 760,
  crumb: 'Reports · Finance',
  title: 'Staff credit',
  actions: files,
  body: `
<div class="row" style="gap:10px">${select('This month')}${muted('Dec 1 – Dec 29, 2026 · all locations')}</div>
${tiles(tile('Owed on Dec 1', '$18.00', 'Opening'), tile('New bills', '$54.44', 'Refunds taken off'), tile('Paid back', '$48.00', '$30.00 of it from wages'), tile('Owed on Dec 29', '$24.44', 'Nothing late'))}
${note('success', 'Matches', 'The opening and closing totals equal <span class="num">1060 Owed by staff</span> on both days.')}
${card(
  'By person',
  '',
  table(
    [['Who'], ['Opening', 'r'], ['New', 'r'], ['Refunded', 'r'], ['Paid back', 'r'], ['Written off', 'r'], ['Moved', 'r'], ['Closing', 'r'], ['Limit', 'r'], ['Oldest due']],
    [
      [link('Ana Costa'), '$0.00', '$0.00', '$0.00', '$0.00', '$0.00', '$10.00', '$10.00', '$150.00', 'Jan 24'],
      [link('Marco Rossi'), '$0.00', '$54.44', '$0.00', cell2('−$30.00', 'Wages'), '$0.00', '−$10.00', '$14.44', '$100.00', 'Jan 24'],
      [link('Priya Shah'), '$18.00', '$0.00', '$0.00', cell2('−$18.00', 'Cash'), '$0.00', '$0.00', '$0.00', '$100.00', '–'],
      bold(['Total', '$18.00', '$54.44', '$0.00', '−$48.00', '$0.00', '$0.00', '$24.44', '', '']),
    ],
  ),
)}`,
});

// ─── the till ────────────────────────────────────────────────────────────────
const big = (t, kind = '') => btn(t, `${kind} lg`);
const pad = `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k) => (k ? `<div class="card" style="height:52px;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:600">${k}</div>` : '<div></div>')).join('')}</div>`;
boards['terminal-staff-credit'] = terminal({
  title: 'On account',
  body: order({
    lines: [{ qty: 1, name: 'Lasagne', price: '$20.00' }],
    totals: [['Subtotal', '$20.00'], ['Tax 8.875%', '$1.78'], ['Total', '$21.78', 'total']],
    pay: '$21.78',
  }),
  over: sheet({
    w: 720,
    head: `<div style="font-size:20px;font-weight:600">Manager approval needed</div><div class="muted">$21.78 on the staff account of Marco Rossi</div>`,
    body: `<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px"><div style="display:flex;flex-direction:column;gap:10px"><div class="semi" style="font-size:16px">Who approves?</div>${choice({ name: 'Ana Costa', sub: 'Manager', on: true })}${choice({ name: 'Alex Morgan', sub: 'Owner' })}<div class="muted">Marco Rossi cannot approve their own.</div></div><div style="display:flex;flex-direction:column;gap:10px"><div class="semi" style="font-size:16px">Ana Costa’s PIN</div>${pad}</div></div>`,
    footer: `${big('Cancel')}${big('Put $21.78 on the account', 'p')}`,
  }),
});
