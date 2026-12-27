// The phase 8 boards, slice 4 (docs/phase-8-plan.md §7): the inventory dashboard. Names and amounts are made up; the categories
// and the places each add up to the stock value, $18,420.55, and the suppliers to what is owed, $4,310.20.
import { cell2, hq, pill, table, tabs, tile } from './lib.mjs';

export const boards = {};
const INV_TABS = ['Dashboard', 'Stock items', 'Categories', 'Places', 'Counts', 'Waste', 'Transfers', 'Needs attention'];
const card = (title, link, body) =>
  `<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:10px"><div class="row" style="justify-content:space-between"><span class="h2">${title}</span><a class="sub">${link}</a></div></div>${body}</div>`;
const share = (name, value, pct) =>
  `<div style="padding:9px 0"><div class="row" style="justify-content:space-between"><span>${name}</span><span class="num">${value} <span class="muted">${pct}%</span></span></div><div style="height:6px;border-radius:3px;background:var(--muted);margin-top:6px"><div style="height:6px;border-radius:3px;width:${pct}%;background:var(--primary)"></div></div></div>`;
const list = (rows) => `<div class="pad" style="padding-top:0">${rows.join('')}</div>`;
const low = (t) => `<span style="color:var(--warning)">${t}</span>`;

boards['inventory-dashboard'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Inventory dashboard',
  body: `
${tabs(INV_TABS, 'Dashboard')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Stock value', '$18,420.55', '118 items in stock')}${tile('Low stock', '4', 'Below their par level')}${tile('We owe suppliers', '$4,310.20', '6 unpaid bills · 1 overdue')}${tile('Open orders', '3', '$2,140.00 on order · 1 overdue')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;align-items:start">
${card(
  'Low stock',
  'All stock items',
  table(
    [['Item'], ['On hand', 'r'], ['Par', 'r']],
    [
      ['Mozzarella fior di latte', low('0 g'), '8 kg'],
      ['House red', low('4 bottles'), '24 bottles'],
      ['Flour 00', low('20 kg'), '50 kg'],
      ['Tomatoes San Marzano', low('9.5 kg'), '12 kg'],
    ],
  ),
)}
${card(
  'Orders on their way',
  'All purchase orders',
  table(
    [['Order'], ['Expected'], ['Total', 'r']],
    [
      [cell2('PO-0042', 'Greco Foods'), `Dec 26 ${pill('warning', 'Overdue')}`, '$412.50'],
      [cell2('PO-0044', 'Harbour Fish'), 'Dec 29', '$638.00'],
      [cell2('PO-0045', 'Vino &amp; Co'), 'Dec 30', '$1,089.50'],
    ],
  ),
)}
${card('Value by category', 'Categories', list([share('Dairy', '$6,310.20', 34), share('Drinks', '$5,902.10', 32), share('Dry goods', '$4,120.00', 22), share('No category', '$2,088.25', 11)]))}
${card('Value by place', 'Places', list([share('Main store', '$14,102.30', 77), share('Kitchen', '$2,981.75', 16), share('Bar', '$1,336.50', 7)]))}
${card(
  'Suppliers we owe',
  'All bills',
  table(
    [['Supplier'], ['Unpaid bills', 'r'], ['Owed', 'r']],
    [
      [cell2('Greco Foods', '<span style="color:var(--danger)">1 overdue</span>'), 3, '$2,480.00'],
      ['Harbour Fish', 2, '$1,220.20'],
      ['Vino &amp; Co', 1, '$610.00'],
    ],
  ),
)}
${card(
  'Needs attention',
  'Last 7 days',
  list([
    `<div class="row" style="justify-content:space-between;padding:8px 0"><span>Menu items sold without a recipe</span><b class="num">2</b></div>`,
    `<div class="row" style="justify-content:space-between;padding:8px 0"><span>Sales that could not take their stock</span><b class="num">0</b></div>`,
    `<div class="row" style="justify-content:space-between;padding:8px 0"><span>Items below zero</span><b class="num">1</b></div>`,
    `<div class="row" style="justify-content:space-between;padding:10px 0 0;border-top:1px solid var(--border)"><span class="sub">Stock compared with the books at 14:00</span>${pill('success', 'Matches')}</div>`,
  ]),
)}
</div>`,
});
