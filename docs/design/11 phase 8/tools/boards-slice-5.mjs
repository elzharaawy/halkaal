// The phase 8 boards, slice 5 (docs/phase-8-plan.md §8): daily closing. Names and amounts are made up.
import { btn, cell2, hq, pill, select, table, tabs, tile } from './lib.mjs';

export const boards = {};
const INV_TABS = ['Dashboard', 'Stock items', 'Categories', 'Places', 'Counts', 'Closing', 'Waste', 'Transfers', 'Needs attention'];
const card = (title, sub, body) =>
  `<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:10px"><div class="h2">${title}</div><div class="sub">${sub}</div></div>${body}</div>`;
const red = (t) => `<span style="color:var(--danger)">${t}</span>`;
const note = (kind, text) =>
  `<div class="card pad" style="background:var(--${kind}-soft);border-color:transparent">${text}</div>`;

boards['daily-closing'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Daily closing',
  actions: select('Mon, Dec 28 (today)', { w: '230px' }),
  body: `
${tabs(INV_TABS, 'Closing')}
<span class="muted">Each place is counted at the end of the day, then checked and posted. One closing per place and day at Camden High St.</span>
<div class="tiles" style="grid-template-columns:repeat(3,1fr)">
${tile('Posted', '1 of 2', 'Places counted every day')}${tile('To review', '1', 'Submitted, not posted yet')}${tile('Net difference', '−$12.40', 'Posted for this day')}
</div>
${card(
  'Places',
  'What is expected stays hidden until a count is submitted.',
  table(
    [['Place'], ['Status'], ['Counted by'], ['Posted by'], ['Difference', 'r'], ['', 'r']],
    [
      [cell2('Kitchen', 'Stations: Grill, Pizza, Pastry'), pill('info', 'To review'), cell2('Marco Rossi', '22:48'), '—', '—', btn('Review', 'p')],
      [cell2('Bar', 'Station: Bar'), pill('success', 'Posted'), cell2('Sara Conti', '23:05'), cell2('Ana Costa', '23:20'), red('−$12.40'), btn('Open')],
      [cell2('Main store', 'Only when you want: it has no station'), pill('muted', 'Not counted'), '—', '—', '—', btn('Start closing')],
    ],
  ),
)}
${card(
  'Last 14 days',
  'A day that was missed can still be closed, until a later count of the same place is posted.',
  table(
    [['Day'], ['Places posted'], ['Net difference', 'r'], ['', 'r']],
    [
      ['Sun, Dec 27', pill('warning', '1 of 2'), red('−$8.15'), `<a class="sub">Open</a>`],
      ['Sat, Dec 26', pill('success', '2 of 2'), red('−$21.60'), `<a class="sub">Open</a>`],
      ['Fri, Dec 25', pill('success', '2 of 2'), '+$3.05', `<a class="sub">Open</a>`],
    ],
  ),
)}`,
});

boards['closing-review'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Daily closing',
  actions: `${btn('Cancel this count')}${btn('Recount selected')}${btn('Post anyway', 'p')}`,
  body: `
${tabs(INV_TABS, 'Closing')}
<span class="muted">Closing of Mon, Dec 28, Kitchen: review</span>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Items counted', '74', 'By Marco Rossi')}${tile('Different from expected', '2', '72 matched')}${tile('Net difference', '−$18.20', 'Loss · tolerance $150.00')}${tile('Gains', '$0.00', '0 items')}
</div>
${note('warning', '<b>Sales may be missing.</b> The Relay here was last seen at 21:52 and may still hold sales of this day. Until they arrive, what they used looks like a loss. Wait for them, or post anyway: that is kept on the closing.')}
<div class="card" style="overflow:hidden">${table(
    [[''], ['Stock item'], ['Expected', 'r'], ['Counted', 'r'], ['Difference', 'r'], ['Value', 'r']],
    [
      ['☐', cell2('Mozzarella fior di latte', 'Fridge'), '3.2 kg', '2.4 kg', '−800 g', red('−$10.80')],
      ['☐', cell2('Prosciutto', 'Fridge'), '1.5 kg', '1.2 kg', '−300 g', red('−$7.40')],
    ],
  )}</div>
<span class="muted">Submitted by Marco Rossi, 22:48. The difference is booked on Dec 28.</span>`,
});
