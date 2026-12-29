// The phase 10 boards, part 2 (docs/phase-10-plan.md): tables and waiters. Names and amounts are made up.
import { btn, card, choice, hq, muted, pad, page, pill, sheet, table, terminal } from './lib.mjs';

export const boards = {};
const big = (t, kind = '') => btn(t, `${kind} lg`);
const head = (t, sub) => `<div style="font-size:20px;font-weight:600">${t}</div><div class="muted">${sub}</div>`;
const stack = (...c) => `<div style="display:flex;flex-direction:column;gap:10px">${c.join('')}</div>`;
const two = (a, b, cols = '1fr 1fr') => `<div style="display:grid;grid-template-columns:${cols};gap:24px">${a}${b}</div>`;
const h = (t) => `<div class="semi" style="font-size:16px">${t}</div>`;
const note = (tone, t) => `<div style="padding:12px 16px;border-radius:8px;background:var(--${tone}-soft)">${t}</div>`;

const line = (qty, name, price, sub = 'Sent 19:12') =>
  `<div style="display:flex;gap:16px;padding:12px 16px;border-bottom:1px solid var(--border)"><span class="semi">${qty}×</span><div class="grow"><div class="semi">${name}</div><div class="small muted">${sub}</div></div><span class="num semi">${price}</span></div>`;
/** The bill on the left; `banner` under its title; `off` greys the buttons. */
const bill = ({ who = 'Marco R.', banner = '', off = false, printOnly = false } = {}) => {
  const dim = off ? 'opacity:.45;' : '';
  const b = (t, on = !off, kind = '') => `<span class="btn ${kind} lg" style="justify-content:center;padding:0;${on ? '' : 'opacity:.45'}">${t}</span>`;
  const items = [['Lasagne', '$18.00'], ['Cacio e pepe', '$16.00'], ['Carbonara', '$18.50'], ['Rigatoni', '$16.50'], ['Ravioli', '$19.00'], ['Pasta of the day', '$17.00']];
  return `<div style="width:380px;flex:none;background:var(--surface);border-right:1px solid var(--border);display:flex;flex-direction:column">
<div class="row" style="padding:14px 16px;border-bottom:1px solid var(--border)"><div class="grow"><div style="font-size:18px;font-weight:600">Table 12 · 4 covers</div><div class="muted">#1042 · ${who} · opened 18:58</div></div>${pill('info', 'Open')}</div>
${banner}
<div style="flex:1">${line(2, 'Lasagne', '$36.00')}${line(3, 'Peroni', '$18.00')}${line(1, 'Tiramisu', '$9.00', 'Not sent')}</div>
<div style="padding:14px 16px;border-top:1px solid var(--border)"><div class="row num" style="justify-content:space-between;font-size:20px;font-weight:700"><span>Total</span><span>$68.59</span></div></div>
<div style="padding:0 12px 12px;display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${b('Discount')}${b('Split bill')}${b('Print bill', !off || printOnly)}</div>
<div style="padding:0 12px 12px;display:grid;grid-template-columns:1fr 1fr;gap:8px">${b('Send to kitchen')}${b('Pay $68.59', !off, 'p')}</div>
<div class="row" style="justify-content:center;gap:20px;padding:0 12px 14px;font-weight:500"><span>Bill asked for</span><span style="${dim}">Move or hand over</span><span style="${dim}">Give free</span></div></div>
<div style="flex:1;padding:16px;${dim}"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">${items.map(([n, p]) => `<div class="card" style="padding:12px"><div style="height:84px;border-radius:8px;background:var(--muted)"></div><div class="semi" style="margin-top:10px">${n}</div><div class="muted num">${p}</div></div>`).join('')}</div></div>`;
};

boards['move-menu'] = terminal({
  title: 'Move or hand over',
  body: bill(),
  over: sheet({
    w: 720,
    head: head('Table 12, bill #1042', 'What do you want to do?'),
    body: `<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${choice({ name: 'Move to another table', sub: 'The whole order, to a free table' })}${choice({ name: 'Join with another bill', sub: 'Everything goes onto that bill' })}${choice({ name: 'Move some items', sub: 'To another bill or a free table' })}${choice({ name: 'Hand over', sub: 'To another waiter' })}</div><div class="muted" style="margin-top:14px">Nothing is sent to the kitchen again. The kitchen screen shows the new table.</div>`,
    footer: big('Cancel'),
  }),
});

const tile = (name, sub, on = false) =>
  `<div style="min-height:64px;padding:8px 12px;border-radius:10px;border:${on ? '2px solid var(--primary)' : '1px solid var(--border)'};background:${on ? 'var(--primary-soft)' : 'var(--surface)'}"><div class="semi" style="font-size:18px">${name}</div><div class="muted small num">${sub}</div></div>`;
const grid = (...t) => `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px">${t.join('')}</div>`;

boards['move-table'] = terminal({
  title: 'Move table',
  body: bill(),
  over: sheet({
    w: 760,
    head: head('Move table 12', 'Choose a free table'),
    body: stack(h('Main room'), grid(tile('T3', '2 seats'), tile('T5', '4 seats', true), tile('T9', '6 seats'), tile('T14', '4 seats')), h('Terrace'), grid(tile('O1', '4 seats'), tile('O2', '4 seats'))),
    footer: `${big('Back')}${big('Move to T5', 'p')}`,
  }),
});

boards['join-bills'] = terminal({
  title: 'Join bills',
  body: bill(),
  over: sheet({
    w: 820,
    head: head('Join bill #1042 with', 'Everything on table 12 goes onto the bill you choose'),
    body: two(
      stack(tile('T7 · #1038', '2 guests · Ana C. · $41.20', true), tile('T8 · #1040', '3 guests · Marco R. · $88.02'), tile('Takeaway #1041', 'Marco R. · $19.60'), `<div style="opacity:.5">${tile('T2 · #1031', 'Part is paid: cannot be joined')}</div>`),
      stack(h('After joining'), table([['', ''], ['', 'r']], [['Table 12, #1042', '$68.59'], ['Table 7, #1038', '$41.20'], ['<b>Table 7, #1038</b>', '<b>$109.79</b>']]), muted('6 guests, waiter Ana C. Every item keeps its price and discount.'), note('warning', 'This cannot be undone. Items can be moved back one by one.')),
    ),
    footer: `${big('Back')}${big('Join into #1038', 'p')}`,
  }),
});

const step = (q, of) => `<span class="row" style="gap:10px"><span class="btn" style="width:44px;height:44px;justify-content:center;padding:0">−</span><b class="num" style="font-size:18px">${q}</b><span class="btn" style="width:44px;height:44px;justify-content:center;padding:0">+</span><span class="muted">of ${of}</span></span>`;
const pick = (on, name, price, q, of) =>
  `<div class="row" style="min-height:60px;padding:8px 14px;border-radius:10px;border:${on ? '2px solid var(--primary)' : '1px solid var(--border)'};background:${on ? 'var(--primary-soft)' : 'var(--surface)'}"><div class="grow"><div class="semi" style="font-size:16px">${name}</div><div class="muted num">${price}</div></div>${step(q, of)}</div>`;
boards['move-items'] = terminal({
  title: 'Move items',
  body: bill(),
  over: sheet({
    w: 960,
    head: head('Move items from table 12', 'Choose what goes, then where'),
    body: two(
      stack(h('Items'), pick(true, 'Lasagne', '$18.00 each', 1, 2), pick(true, 'Peroni', '$6.00 each', 3, 3), pick(false, 'Tiramisu', '$9.00 · not sent', 0, 1)),
      stack(h('To a free table'), grid(tile('T3', '2'), tile('T5', '4', true), tile('T9', '6'), tile('O1', '4')), `<div class="row" style="justify-content:space-between"><span>Guests who go along</span>${step(2, 4)}</div>`, h('Or onto an open bill'), `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${tile('T7 · #1038', '$41.20')}${tile('T8 · #1040', '$88.02')}</div>`),
    ),
    footer: `${big('Back')}${big('Move 4 items to T5', 'p')}`,
  }),
});

boards['hand-over'] = terminal({
  title: 'Hand over',
  body: bill(),
  over: sheet({
    w: 640,
    head: head('Give table 12 to', 'Reports keep who opened the bill and who took each payment'),
    body: stack(choice({ name: 'Ana Costa', sub: 'Manager · on shift', on: true }), choice({ name: 'Priya Shah', sub: 'Staff · on shift' }), choice({ name: 'Sam Lee', sub: 'Staff' })),
    footer: `${big('Back')}${big('Hand over to Ana', 'p')}`,
  }),
});

const banner = `<div style="padding:12px 16px;background:var(--warning-soft);border-bottom:1px solid var(--border)"><div class="semi">Ana C.’s bill</div><div class="small">You can look at it and print it. A manager’s PIN lets you change it.</div><div style="margin-top:8px">${btn('Change this bill')}</div></div>`;
boards['protected-bill'] = terminal({ title: 'Another waiter’s bill', body: bill({ who: 'Ana C.', banner, off: true, printOnly: true }) });
boards['protected-pin'] = terminal({
  title: 'Another waiter’s bill',
  body: bill({ who: 'Ana C.', banner, off: true, printOnly: true }),
  over: sheet({
    w: 760,
    head: head('Manager approval needed', 'Change Ana C.’s bill #1042 · open to you for 15 minutes'),
    body: two(stack(h('Who approves?'), choice({ name: 'Ana Costa', sub: 'Manager', on: true }), choice({ name: 'Alex Morgan', sub: 'Owner' })), stack(h('Their PIN'), pad(2))),
    footer: `${big('Cancel')}${big('Open the bill', 'p')}`,
  }),
});

const paper = (copy) => `<div class="card" style="width:340px;padding:24px;font-family:ui-monospace,monospace;font-size:14px;line-height:1.6"><div style="text-align:center"><b style="font-size:17px">Nonna's Kitchen</b><br>Camden High St</div>${copy ? '<div style="text-align:center;font-weight:700;font-size:20px;margin:10px 0">COPY</div>' : '<div style="height:10px"></div>'}<div>Bill #1042 &nbsp; Table 12<br>Served by Ana C.</div><hr style="border:0;border-top:1px dashed var(--border)"><div class="row" style="justify-content:space-between"><span>2 Lasagne</span><span>$36.00</span></div><div class="row" style="justify-content:space-between"><span>3 Peroni</span><span>$18.00</span></div><hr style="border:0;border-top:1px dashed var(--border)"><div class="row" style="justify-content:space-between"><b>Total</b><b>$58.79</b></div><div class="row" style="justify-content:space-between"><span>Card</span><span>$58.79</span></div></div>`;
boards['receipt-copy'] = page(
  'COPY',
  `<div class="board" style="width:960px;height:520px;padding:32px;gap:40px;justify-content:center;background:var(--background)"><div style="display:flex;flex-direction:column;gap:12px">${h('First print')}${paper(false)}</div><div style="display:flex;flex-direction:column;gap:12px">${h('Every later print')}${paper(true)}</div></div>`,
);

boards['hq-protect-bills'] = hq({
  active: 'Locations',
  h: 620,
  crumb: 'Locations',
  title: 'Camden High St',
  body: `${card('Waiters’ bills', 'Who may change a bill on this venue’s tills.', `<div class="pad row" style="justify-content:space-between;align-items:flex-start;gap:24px"><div><div class="semi">Protect other waiters’ bills</div><div class="muted" style="margin-top:4px;max-width:620px">On: changing or taking payment for another waiter’s bill needs the permission “Change another waiter’s bill” or a manager’s PIN. Everybody can always look at a bill and print it.</div></div>${pill('neutral', 'Off')}</div><div class="pad" style="padding-top:0">${btn('Turn on', 'p')}</div>`)}${note('warning', 'This venue’s Relay is 0.1.6. Its tills protect bills from Relay 0.1.11.')}`,
});

boards['hq-order-history'] = hq({
  active: 'Orders',
  h: 700,
  crumb: 'Orders',
  title: 'Bill #1038',
  actions: pill('success', 'Paid'),
  body: `${card('Staff', '', table([['Who'], ['What they did']], [['Ana Costa', 'Opened the order · Took payment'], ['Marco Rossi', 'Has the bill now · Joined a bill']]))}${card('What happened', '', table([['Time'], ['What'], ['Details']], [['18:41', 'Order opened', 'Ana C. · table 7'], ['19:20', 'Bill joined', '#1042 from table 12 · 3 items · Marco R.'], ['19:24', 'Items moved here', '1× Lasagne from #1040, table 8 · Marco R.'], ['19:31', 'Moved to another table', 'T7 to T5 · Ana C.'], ['19:40', 'Handed over', 'From Ana C. to Marco R. · by Ana C.'], ['20:05', 'Paid $109.79', 'Card · Ana C.']]))}`,
});
