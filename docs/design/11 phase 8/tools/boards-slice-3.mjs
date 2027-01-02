// The phase 8 boards, slice 3 (docs/phase-8-plan.md §6): storage places inside a venue. Names and amounts are made up;
// the places add up to the venue's stock on every board: $18,420.55.
import { btn, cell, cell2, field, hq, icon, input, pill, select, table, tabs, tile } from './lib.mjs';

export const boards = {};
const INV_TABS = ['Stock items', 'Categories', 'Places', 'Counts', 'Waste', 'Transfers', 'Needs attention'];
const dots = `<span class="muted" style="font-weight:700;letter-spacing:1px">···</span>`;
const store = pill('info', 'Store');
const kitchen = pill('warning', 'Kitchen');
const event = (what, who) => `<div style="padding:10px 0;border-top:1px solid var(--border)"><div>${what}</div><div class="sub">${who}</div></div>`;
const bold = (t) => `<b>${t}</b>`;

const page = (over = '') =>
  hq({
    active: 'Inventory',
    crumb: 'Inventory',
    title: 'Storage places',
    actions: `${btn('New place', '', 'plus')}${btn('Move stock', 'p')}`,
    body: `
${tabs(INV_TABS, 'Places')}
<div class="row" style="justify-content:space-between"><span class="muted">Where stock is inside Camden High St. Moving it changes no amount in the books.</span></div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;align-items:start">
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card" style="overflow:hidden">${table(
      [['Place'], ['Kind'], ['Items', 'r'], ['Value', 'r'], ['']],
      [
        [cell2('Main store', 'Deliveries arrive here'), store, 118, '$14,102.30', dots],
        [cell2('Kitchen', 'Stations: Grill, Pizza, Pastry'), kitchen, 74, '$2,981.75', dots],
        [cell2('Bar', `Station: Bar · sales without a station take from here`), kitchen, 31, '$1,336.50', dots],
        [bold('Total'), '', '', bold('$18,420.55'), ''],
      ],
    )}</div>
<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:8px"><div class="h2">Stations</div><div class="sub">A sale takes its ingredients from its station's place.</div></div>${table(
      [['Station'], ['Takes stock from']],
      [
        ['Grill', cell('Kitchen', { w: '260px', down: true })],
        ['Pizza', cell('Kitchen', { w: '260px', down: true })],
        ['Pastry', cell('Kitchen', { w: '260px', down: true })],
        ['Bar', cell('Bar', { w: '260px', down: true })],
      ],
    )}</div></div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad"><div class="h2" style="margin-bottom:10px">Latest moves</div>
${event('<span class="semi">Main store → Kitchen</span><br>Mozzarella 6 kg, Tomatoes 10 kg, Flour 25 kg', 'Ana Costa · Dec 28, 08:40')}
${event('<span class="semi">Main store → Bar</span><br>House red 12 bottles', 'Ana Costa · Dec 28, 08:35')}</div>
<div class="card pad"><div class="h2" style="margin-bottom:10px">History</div>
${event('Station Bar takes from Bar (before: Main store)', 'Alex Morgan · Dec 27, 16:12')}
${event('Bar added', 'Alex Morgan · Dec 27, 16:10')}</div></div>
</div>${over}`,
  });

boards['storage-places'] = page();

const line = (name, there, qty) => `<div style="display:grid;grid-template-columns:minmax(0,1fr) 130px 24px;gap:10px;align-items:center"><div>${cell2(name, there)}</div>${cell(qty, { right: true })}<span class="muted">✕</span></div>`;
boards['place-move'] = page(`<div style="position:absolute;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;gap:24px;z-index:5">
<div class="card" style="width:560px;box-shadow:0 20px 50px rgba(15,23,42,.25)"><div class="pad" style="padding:20px 24px 8px"><div class="row" style="justify-content:space-between"><span style="font-size:18px;font-weight:600">Move stock</span><span class="muted">✕</span></div></div>
<div style="padding:8px 24px 20px;display:flex;flex-direction:column;gap:14px">
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('From', select('Main store'))}${field('To', select('Kitchen'))}</div>
${line('Mozzarella fior di latte', '14.2 kg in Main store', '6 kg')}
${line('Tomatoes San Marzano', '32 kg in Main store', '10 kg')}
${line('Flour 00', `<span style="color:var(--danger)">Only 20 kg in Main store</span>`, '25 kg')}
<div class="input"><span class="row muted" style="gap:8px">${icon('search', 16)}Add a stock item</span></div>
${field('Note (optional)', input('Morning prep'))}
<div class="sub">Nothing is posted: the venue holds the same stock at the same cost.</div></div>
<div class="row" style="justify-content:flex-end;padding:14px 24px;border-top:1px solid var(--border)">${btn('Cancel')}${btn('Move 3 items', 'p')}</div></div></div>`);

boards['item-places'] = hq({
  active: 'Inventory',
  crumb: 'Inventory · Stock items',
  title: 'Mozzarella fior di latte',
  actions: `${btn('Transfer')}${btn('Move stock', 'p')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('On hand', '20.0 kg', 'Camden High St')}${tile('Average cost', '$9.62 / kg', 'The same in every place')}${tile('Value', '$192.40', 'Account 1200')}${tile('Reorder level', '8 kg', 'For the whole venue')}
</div>
<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:8px"><div class="h2">Where it is</div></div>${table(
    [['Place'], ['Kind'], ['On hand', 'r'], ['Value', 'r']],
    [
      ['Main store', store, '14.2 kg', '$136.60'],
      ['Kitchen', kitchen, '7.0 kg', '$67.34'],
      [cell2('Bar', 'Sold here without a move'), kitchen, '<span style="color:var(--danger)">−1.2 kg</span>', '−$11.54'],
      [bold('Total'), '', bold('20.0 kg'), bold('$192.40')],
    ],
  )}</div>
<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:8px"><div class="h2">Movements</div></div>${table(
    [['When'], ['What'], ['Place'], ['Quantity', 'r'], ['Value', 'r']],
    [
      ['Dec 28, 13:05', 'Sale · Order #42', 'Kitchen', '−0.25 kg', '−$2.41'],
      ['Dec 28, 08:40', 'Moved · To Kitchen', 'Main store', '−6 kg', '–'],
      ['Dec 28, 08:40', 'Moved · From Main store', 'Kitchen', '+6 kg', '–'],
      ['Dec 27, 10:15', 'Delivery · PO-0042 from Greco Foods', 'Main store', '+10 kg', '+$96.20'],
    ],
  )}</div>`,
});

boards['count-place'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Counts',
  actions: btn('Start a count', 'p', 'check'),
  body: `
${tabs(INV_TABS, 'Counts')}
<div class="card" style="overflow:hidden">${table(
    [['Count'], ['Place'], ['Status'], ['Items', 'r'], ['Difference', 'r'], ['By']],
    [
      ['Dec 28', 'Kitchen', pill('info', 'Counting'), 41, '–', 'Ana C.'],
      ['Dec 28', 'Bar', pill('warning', 'To review'), 31, '−$14.20', 'Marco R.'],
      ['Dec 9', 'Main store', pill('success', 'Posted'), 118, '−$22.75', 'Ana C.'],
    ],
  )}</div><div style="position:absolute;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:5">
<div class="card" style="width:460px;box-shadow:0 20px 50px rgba(15,23,42,.25)"><div class="pad" style="padding:20px 24px 8px"><div class="row" style="justify-content:space-between"><span style="font-size:18px;font-weight:600">Start a count</span><span class="muted">✕</span></div></div>
<div style="padding:8px 24px 20px;display:flex;flex-direction:column;gap:14px">${field('Place', select('Main store'), '118 items were ever here. You can add others while counting.')}${field('What to count', select('Everything there'), 'Or one storage area, or one type')}</div>
<div class="row" style="justify-content:flex-end;padding:14px 24px;border-top:1px solid var(--border)">${btn('Cancel')}${btn('Start', 'p')}</div></div></div>`,
});
