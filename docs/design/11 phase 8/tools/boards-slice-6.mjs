// The phase 8 boards, slice 6 (docs/phase-8-plan.md §9): how the cost of food is booked. Names and amounts are made up.
import { btn, cell2, field, hq, pill, select, table } from './lib.mjs';

export const boards = {};
const card = (title, sub, body) =>
  `<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:10px"><div class="h2">${title}</div><div class="sub">${sub}</div></div>${body}</div>`;
const method = (on, name, when, text) =>
  `<div class="card pad" style="${on ? 'border-color:var(--primary);background:var(--primary-soft)' : ''}"><div class="row" style="justify-content:space-between"><span class="h2">${name}</span>${on ? pill('success', 'In use') : ''}</div><div class="semi" style="margin:6px 0">${when}</div><div class="sub">${text}</div></div>`;

const page = (over = '') =>
  hq({
    active: 'Settings',
    crumb: 'Settings',
    title: 'Inventory method',
    actions: btn('Change the method', 'p'),
    body: `
<span class="muted">When the cost of food reaches the books of Nonna's Kitchen. It is one setting for all its venues.</span>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px">
${method(true, 'Recipe', 'When a dish is paid', 'Each sale books what its recipes use. Needs recipes that are right.')}
${method(false, 'Simple', 'When stock goes to a kitchen', 'A move from a store to a kitchen is the cost. Sales book none. Needs every move to be logged.')}
${method(false, 'Audit', 'When everything is counted', 'Opening + received − waste − what is left. Profit and loss shows food cost only after a full count.')}
</div>
${card(
  'Change under way: Recipe → Simple on Jan 1, 2027',
  'It happens by itself once every place is closed for Thu, Dec 31. Asked for by Alex Morgan, Dec 28.',
  `${table(
    [['Venue'], ['Closings of Dec 31'], ['Sales'], ['']],
    [
      [cell2('Camden High St', 'Bar is missing'), pill('warning', '2 of 3'), pill('success', 'All in'), `<a class="sub">Daily closing</a>`],
      [cell2('Harbour Yard', ''), pill('success', '2 of 2'), pill('warning', 'Relay still sending'), `<a class="sub">Daily closing</a>`],
    ],
  )}<div class="pad row" style="justify-content:space-between"><span class="sub">If this is not complete by Jan 7, the method stays Recipe.</span>${btn('Call it off')}</div>`,
)}
${card(
  'History',
  'Changes that happened, were called off, or were missed.',
  table(
    [['Change'], ['First day'], ['Result'], ['By']],
    [['Recipe → Audit', 'Dec 1, 2026', pill('muted', 'Called off'), 'Alex Morgan, Nov 20']],
  ),
)}${over}`,
  });
boards['inventory-method'] = page();
boards['method-change'] = page(`<div style="position:absolute;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:5">
<div class="card" style="width:560px;box-shadow:0 20px 50px rgba(15,23,42,.25)"><div class="pad" style="padding:20px 24px 8px"><div class="row" style="justify-content:space-between"><span style="font-size:18px;font-weight:600">Change the inventory method</span><span class="muted">✕</span></div></div>
<div style="padding:8px 24px 20px;display:flex;flex-direction:column;gap:14px">
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('New method', select('Simple'))}${field('From', select('January 2027'))}</div>
<div class="card pad" style="background:var(--info-soft);border-color:transparent"><b>What happens</b><br>1. Every place of every venue posts its daily closing for Thu, Dec 31.<br>2. On Jan 1 the stock in the kitchens is booked as cost (Dr 5000-5020, Cr 1200-1220), once.<br>3. From then on a move from a store to a kitchen is the cost, and sales book none.</div>
<div class="card pad" style="background:var(--success-soft);border-color:transparent">All 2 venues are set up for Simple: deliveries arrive in a store, stations take from kitchens.</div>
<div class="row" style="justify-content:flex-end;gap:10px">${btn('Cancel')}${btn('Change on January 1', 'p')}</div></div></div></div>`);
