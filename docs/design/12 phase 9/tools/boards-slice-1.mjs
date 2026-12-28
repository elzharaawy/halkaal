// The phase 9 boards, slice 1 (docs/phase-9-plan.md §4): customer ledger, supplier bills by age. Names and amounts are made up.
import { bold, btn, card, cell2, files, hq, link, muted, pill, select, table, tile } from './lib.mjs';

export const boards = {};
const tiles = (...t) => `<div class="tiles" style="display:grid;grid-template-columns:repeat(${t.length},1fr);gap:16px">${t.join('')}</div>`;
const ok = (t) => `<div class="card pad row" style="gap:10px;background:var(--success-soft);border-color:transparent">${pill('success', 'Matches')}<span>${t}</span></div>`;

boards['customer-ledger'] = hq({
  active: 'Reports',
  crumb: 'Reports · Finance',
  title: 'Customer ledger',
  actions: files,
  body: `
<div class="row" style="gap:10px">${select('This month')}${muted('Dec 1 – Dec 28, 2026 · all locations')}</div>
${tiles(tile('Opening', '$320.00', 'Owed before Dec 1'), tile('Charged', '$254.44', 'Less $10.00 refunded'), tile('Paid', '$250.00', 'And $40.00 written off'), tile('Closing', '$274.44', '3 customers owe'))}
${ok('Opening and closing equal <span class="num">1050 Owed by guests</span>: $320.00 and $274.44.')}
${card(
  'By customer',
  'Click a name for the statement.',
  table(
    [['Customer'], ['Opening', 'r'], ['Charged', 'r'], ['Refunded', 'r'], ['Paid', 'r'], ['Written off', 'r'], ['Paid back', 'r'], ['Closing', 'r']],
    [
      [link('Bright Dental Ltd'), '$160.00', '$200.00', '–', '−$150.00', '–', '–', '$210.00'],
      [link('Dana Whitfield'), '$120.00', '$54.44', '−$10.00', '−$100.00', '–', '–', '$64.44'],
      [link('Lena Ortiz'), '$40.00', '–', '–', '–', '−$40.00', '–', '$0.00'],
      bold(['Total', '$320.00', '$254.44', '−$10.00', '−$250.00', '−$40.00', '$0.00', '$274.44']),
    ],
  ),
)}
${muted('Not counted yet: $18.20 on bills that are still open.')}`,
});

boards['customer-statement'] = hq({
  active: 'Reports',
  crumb: 'Reports · Customer ledger',
  title: 'Statement: Dana Whitfield',
  actions: `${btn('Open customer')}${files}`,
  body: `
<div class="row" style="gap:10px">${select('This month')}${muted('Dec 1 – Dec 28, 2026')}</div>
${tiles(tile('Opening', '$120.00', 'Dec 1'), tile('Closing', '$64.44', 'Dec 28'), tile('Not due yet', '$44.44', ''), tile('Late', '$20.00', 'Up to 30 days late'))}
${card(
  'Movements',
  'Each on its day in the books.',
  table(
    [['Day'], ['What'], ['Where'], ['Charged', 'r'], ['Paid or taken off', 'r'], ['Balance', 'r']],
    [
      bold(['Dec 1', 'Opening balance', '', '', '', '$120.00']),
      ['Dec 4', link('Bill #10482'), 'Camden High St', '$54.44', '', '$174.44'],
      ['Dec 9', cell2(link('Bill #10482'), 'Refunded to the account'), 'Camden High St', '', '$10.00', '$164.44'],
      ['Dec 20', cell2('Paid by bank', 'Taken by Alex Morgan'), 'Camden High St', '', '$100.00', '$64.44'],
      bold(['Dec 28', 'Closing balance', '', '', '', '$64.44']),
    ],
  ),
)}`,
});

const tabs = (on) =>
  `<div class="row" style="gap:20px;border-bottom:1px solid var(--border)">${['By age', 'Payments'].map((t) => `<span style="padding:8px 2px;${t === on ? 'font-weight:600;color:var(--primary);border-bottom:2px solid var(--primary)' : ''}">${t}</span>`).join('')}</div>`;
boards['supplier-aging'] = hq({
  active: 'Reports',
  crumb: 'Reports · Finance',
  title: 'Supplier bills by age',
  actions: `${select('All locations')}${files}`,
  body: `
${tabs('By age')}
<div class="row" style="gap:10px"><span>As of</span>${select('Dec 28, 2026')}</div>
${tiles(tile('Unpaid', '$2,140.00', '5 bills, 2 suppliers'), tile('Late', '$890.00', '3 bills'), tile('Over 90 days late', '$150.00', '1 bill'))}
${ok('$2,140.00 on bills and $300.00 typed by hand equal the $2,440.00 on <span class="num">2300 Accounts payable</span>.')}
${card(
  'By supplier',
  'Days late, counted from the day each bill was due.',
  table(
    [['Supplier'], ['Not due', 'r'], ['1–30', 'r'], ['31–60', 'r'], ['61–90', 'r'], ['Over 90', 'r'], ['Unpaid', 'r']],
    [
      bold(['Fresh Farms', '$850.00', '$500.00', '–', '–', '–', '$1,350.00']),
      [cell2(link('INV-2231'), 'Dec 20 · due Jan 19 · Camden High St'), '$850.00', '', '', '', '', '$850.00'],
      [cell2(link('INV-2188'), 'Nov 15 · due Dec 15 · Camden High St'), '', '$500.00', '', '', '', '$500.00'],
      bold(['CleanCo', '$400.00', '–', '$240.00', '–', '$150.00', '$790.00']),
      [cell2(link('Deep clean'), 'Dec 10 · due Jan 9 · Soho'), '$400.00', '', '', '', '', '$400.00'],
      bold(['Total', '$1,250.00', '$500.00', '$240.00', '$0.00', '$150.00', '$2,140.00']),
    ],
  ),
)}`,
});
boards['supplier-payments'] = hq({
  active: 'Reports',
  crumb: 'Reports · Finance',
  title: 'Supplier bills by age',
  actions: `${select('All locations')}${files}`,
  body: `
${tabs('Payments')}
<div class="row" style="gap:10px">${select('This month')}${select('All suppliers')}</div>
${tiles(tile('Paid', '$1,320.00', '3 payments'), tile('By bank', '$1,200.00', ''), tile('From the drawer', '$120.00', ''), tile('Credit notes', '$45.00', 'No money moved'))}
${card(
  'Payments',
  '',
  table(
    [['Day'], ['Supplier'], ['Bill'], ['Where'], ['How'], ['Reference'], ['By'], ['Amount', 'r']],
    [
      ['Dec 22', 'Fresh Farms', link('INV-2150'), 'Camden High St', 'Bank', 'TRF 8812', 'Alex Morgan', '$900.00'],
      ['Dec 18', 'CleanCo', link('Gloves and soap'), 'Soho', 'Drawer', '–', 'Ana Costa', '$120.00'],
      ['Dec 11', 'Fresh Farms', link('INV-2150'), 'Camden High St', 'Bank', 'TRF 8790', 'Alex Morgan', '$300.00'],
      bold(['Total', '', '', '', '', '', '', '$1,320.00']),
    ],
  ),
)}
${card('Credit notes', '', table([['Day'], ['Supplier'], ['Bill'], ['Where'], ['Number'], ['Reason'], ['By'], ['Amount', 'r']], [['Dec 14', 'Fresh Farms', link('INV-2188'), 'Camden High St', 'CN-77', 'Two crates spoiled', 'Ana Costa', '$45.00']]))}`,
});
