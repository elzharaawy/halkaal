// The loyalty boards. One entry per PNG; render.mjs writes them. Sums follow docs/loyalty-plan.md: a reward comes off before
// tax, points are 1 per whole $1 of what is left before tax and tips, tax is 8.875% per line.
import {
  btn,
  cell2,
  choice,
  field,
  filter,
  hq,
  icon,
  input,
  order,
  pill,
  rows,
  select,
  sheet,
  table,
  tabs,
  terminal,
  tile,
} from './lib.mjs';

export const boards = {};

const big = (text, kind = '') => btn(text, `${kind} lg`);
const head = (title, sub) => `<div style="font-size:20px;font-weight:600">${title}</div><div class="muted">${sub}</div>`;
const none = '<span class="muted">—</span>';
const lasagne = { name: 'Lasagne', price: '18.00' };
const tiramisu = { name: 'Tiramisu', price: '7.00' };
const box = (html) => `<div style="padding:18px;border-radius:12px;background:var(--background);display:flex;flex-direction:column;gap:14px">${html}</div>`;
const tick = (on, text, sub = '') =>
  `<div class="row" style="align-items:flex-start;gap:10px"><span style="width:18px;height:18px;margin-top:1px;border-radius:4px;flex:none;display:flex;align-items:center;justify-content:center;${on ? 'background:var(--primary)' : 'border:1px solid var(--border)'}">${on ? icon('check', 13, 'var(--on-primary)') : ''}</span><div>${text}${sub ? `<div class="sub">${sub}</div>` : ''}</div></div>`;

// ─── 1. HQ: loyalty ──────────────────────────────────────────────────────────
const TABS = ['Customers', 'Segments', 'Guest credit', 'Loyalty'];
boards['loyalty'] = hq({
  crumb: 'Customers',
  title: 'Loyalty',
  actions: `${btn('Export', '', 'down')}${btn('Settings')}`,
  body: `
${tabs(TABS, 'Loyalty')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Members', '164', '12 joined this month')}
${tile('Points not used yet', '18,240', 'Worth up to $912.00 in rewards')}
${tile('Rewards used this month', '$185.00', '37 rewards, off before tax')}
${tile('Expire in the next 30 days', '640', '5 members not seen for 11 months')}
</div>
<div class="row" style="justify-content:space-between">${filter(['All', 'Can use a reward', 'Expiring soon'], 'All')}<span class="search" style="width:300px">${icon('search', 16)}Name or phone</span></div>
<div class="card" style="overflow:hidden">${table(
    [['Member'], ['Phone'], ['Points', 'r'], ['Worth now', 'r'], ['Last visit'], ['Points expire'], ['']],
    [
      [cell2('Dana Whitfield', 'Joined Mar 8, 2026'), '(212) 555-0142', '60', none, 'Dec 25', 'Dec 25, 2027', '›'],
      [cell2('Mei Tanaka', 'Joined Aug 2, 2026'), '(212) 555-0129', '498', '$20.00', 'Dec 21', 'Dec 21, 2027', '›'],
      [cell2('Harbor Dental', 'Company · 562 waiting for payment'), '(212) 555-0117', '1,240', '$60.00', 'Dec 17', 'Dec 17, 2027', '›'],
      [cell2('Luis Ortega', 'Joined Jan 20, 2026'), '(212) 555-0188', '287', '$10.00', 'Oct 6', 'Oct 6, 2027', '›'],
      [cell2('Ivy Brandt', 'Joined Jan 4, 2026'), '(212) 555-0151', '145', '$5.00', 'Jan 11', pill('warning', 'Jan 11, 2027'), '›'],
    ],
  )}</div>
<div class="sub">1–5 of 164. "Worth now" counts whole rewards only: 100 points are $5.00 off. Rewards used equal the account "Loyalty rewards" in the books.</div>`,
});

// ─── 2. HQ: loyalty settings ─────────────────────────────────────────────────
const line = (a, b, c, d) =>
  `<div class="row" style="gap:12px;flex-wrap:wrap">${a}<div style="width:96px">${input(b)}</div>${c}${d ?? ''}</div>`;
boards['loyalty-settings'] = hq({
  crumb: 'Customers · Loyalty',
  title: 'Loyalty settings',
  actions: `${btn('Cancel')}${btn('Save', 'p')}`,
  h: 960,
  body: `
<div style="display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:16px;align-items:start">
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad" style="display:flex;flex-direction:column;gap:14px"><div class="row" style="justify-content:space-between"><span class="h2">Points</span>${pill('success', 'On')}</div>
${line('Guests get', '1', 'point for every $1.00 they pay for, before tax and tips.')}
<div class="sub">Whole dollars, after discounts and rewards. Free items earn nothing.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:14px"><div class="h2">Reward</div>
${line('Every', '100', 'points are', `<div style="width:110px">${input('$5.00')}</div>off a bill, before tax.`)}
${field('Most rewards on one bill', select('As many as fit'), 'A reward never makes a bill free: something is always left to pay.')}
${tick(false, 'Rewards may be used on alcohol', 'Off: some states limit discounts on alcohol. Ask your accountant before turning this on.')}</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:14px"><div class="h2">Points expire</div>
${line('After', '12', 'months without a visit.')}
<div class="sub">One paid bill keeps all of a guest's points for another 12 months. A shorter time starts 30 days after you save it.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="h2">On the receipt</div>
${tick(true, 'Points earned, used and left')}
${tick(true, 'The day they expire')}</div></div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="h2">What it gives away</div>${rows([
    ['Guest pays for', '$100.00'],
    ['Points', '100'],
    ['Worth', '$5.00'],
    ['Of sales, at most', '5.0%', true],
  ])}<div class="sub">Less in practice: some points are never used.</div></div>
<div class="note warning">${icon('warn', 18, 'var(--warning)')}<div>Points already given count under the new reward too. 18,240 points are worth up to $912.00 today.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:10px"><div class="h2">Changes</div>
<div class="row" style="justify-content:space-between"><span>Reward $5.00 per 100</span><span class="muted">Mar 1, Alex M.</span></div>
<div class="row" style="justify-content:space-between"><span>Loyalty turned on</span><span class="muted">Mar 1, Alex M.</span></div>
<div class="sub">A bill uses the settings of the moment it was paid, also when it arrives later from a Relay.</div></div></div></div>`,
});

// ─── 3. HQ: one customer's points ────────────────────────────────────────────
const plus = (t) => `<span class="num" style="color:var(--success)">+${t}</span>`;
const minus = (t) => `<span class="num">−${t}</span>`;
boards['customer-points'] = hq({
  crumb: 'Customers',
  title: 'Dana Whitfield',
  actions: `${btn('Edit')}${btn('Correct points')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Visits', '15', 'First Mar 8, last Dec 25')}
${tile('Spent', '$632.30', 'Before tax, after refunds')}
${tile('Points', '60', '40 more for $5.00 off')}
${tile('Waiting', '77', 'Counted once two bills on credit are paid')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start">
<div class="card" style="overflow:hidden"><div class="pad" style="padding-bottom:0">${tabs(['Bills', 'Guest credit', 'Points'], 'Points')}</div>${table(
    [['Date'], ['What'], ['Bill'], ['Points', 'r'], ['Left', 'r']],
    [
      ['Dec 25, 13:20', 'Earned on $20.00', '<a>#10482</a>', plus('20'), '60'],
      ['Dec 25, 13:20', 'Reward used, $5.00 off', '<a>#10482</a>', minus('100'), '40'],
      ['Dec 19, 20:14', `${pill('warning', 'Waiting')} On credit, $44.55`, '<a>#10451</a>', '<span class="muted">44</span>', '140'],
      ['Dec 12, 19:32', `${pill('warning', 'Waiting')} On credit, $33.06`, '<a>#10407</a>', '<span class="muted">33</span>', '140'],
      ['Nov 28, 13:40', 'Taken back: refund of $12.00', '<a>#10352</a>', minus('12'), '140'],
      ['Nov 28, 13:05', 'Earned on $48.04', '<a>#10352</a>', plus('48'), '152'],
      ['Nov 20, 11:02', 'Corrected by Alex M.: "forgot to give number"', none, plus('34'), '104'],
    ],
  )}<div class="pad sub" style="border-top:1px solid var(--border)">Lines are never changed: a refund or correction adds its own.</div></div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="row" style="justify-content:space-between"><span class="h2">Loyalty</span>${pill('success', 'Member')}</div><div class="bar"><i style="width:60%"></i></div>${rows([
    ['Points', '60'],
    ['Next reward at', '100'],
    ['Joined', 'Mar 8, 2026'],
    ['Expire if not seen by', 'Dec 25, 2027'],
  ])}<div class="row">${btn('Leave loyalty')}</div><div class="sub">Leaving takes the points away; the customer stays.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px"><div class="h2">Contact</div>${rows([
    ['Phone', '(212) 555-0142'],
    ['Offers by e-mail', 'Yes, since Mar 8'],
  ])}</div></div></div>`,
});

// ─── 4. Terminal: find the guest by phone ────────────────────────────────────
const plain = order({
  lines: [lasagne, tiramisu],
  totals: [['Subtotal', '$25.00'], ['Tax 8.875%', '$2.22'], ['Total', '$27.22', 'total']],
  pay: '$27.22',
});
const keys = `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', '⌫'].map((k) => `<span class="btn" style="height:60px;justify-content:center;font-size:${k === 'Clear' ? 14 : 22}px;font-weight:600">${k}</span>`).join('')}</div>`;
boards['terminal-loyalty-find'] = terminal({
  title: 'Loyalty: find the guest',
  body: plain,
  over: sheet({
    w: 860,
    head: head('Loyalty', "Table 12 · #10482. Type the guest's phone number."),
    body: `<div style="display:grid;grid-template-columns:300px 1fr;gap:28px"><div style="display:flex;flex-direction:column;gap:14px"><div class="input lg num" style="font-size:22px;font-weight:600;height:60px">(212) 555-0142</div>${keys}</div>
<div style="display:flex;flex-direction:column;gap:14px">${choice({ name: 'Dana Whitfield', sub: 'Phone ends 0142', on: true })}
${box(`${rows([['Points', '140'], ['Can use', '1 reward, $5.00 off'], ['This bill earns', '25 points']])}<div class="small muted">Ask for the name before you use points: a phone number alone does not prove who it is.</div>`)}
<div class="note info">${icon('info', 18, 'var(--info)')}<div>Number not known? <span class="semi">Add guest</span> asks for a name and the guest's yes to keeping their details.</div></div></div></div>`,
    footer: `${big('Cancel')}${big('Only earn points')}${big('Use $5.00 off', 'p')}`,
  }),
});

// ─── 5. Terminal: the bill with a reward ─────────────────────────────────────
boards['terminal-loyalty-reward'] = terminal({
  title: 'Order with a reward',
  body: order({
    lines: [lasagne, tiramisu],
    totals: [
      ['Subtotal', '$25.00'],
      ['Loyalty reward, 100 points · Remove', '−$5.00', 'off'],
      ['Tax 8.875%', '$1.78'],
      ['Total', '$21.78', 'total'],
      ['Dana W. earns 20 points', '60 left after', 'off'],
    ],
    pay: '$21.78',
  }),
});

// ─── 6. Terminal: a split bill ───────────────────────────────────────────────
const part = (n, who, sub, state) =>
  `<div class="card" style="padding:18px 20px;display:flex;flex-direction:column;gap:12px"><div class="row" style="justify-content:space-between"><span style="font-size:17px;font-weight:600">Part ${n} of 2</span>${state}</div><div class="num" style="font-size:28px;font-weight:700">$10.89</div><div class="small muted num">$10.00 + $0.89 tax</div><div class="row" style="min-height:64px;padding:10px 16px;border-radius:10px;border:1px solid var(--border)"><div class="grow"><div class="semi">${who}</div><div class="small muted">${sub}</div></div>${n === 2 ? '<span style="color:var(--primary)" class="semi">Change</span>' : ''}</div><span class="btn ${n === 2 ? 'p' : ''} lg" style="justify-content:center">${n === 2 ? 'Pay $10.89' : 'Receipt'}</span></div>`;
boards['terminal-loyalty-split'] = terminal({
  title: 'Split bill with points',
  crumb: `<span class="semi" style="color:var(--text)">‹ &nbsp;Table 12 · Split bill</span>`,
  body: `<div style="flex:1;padding:20px;display:flex;flex-direction:column;gap:16px"><div class="card row" style="padding:18px 24px;justify-content:space-between"><div><div class="muted">Total after the reward</div><div class="num" style="font-size:30px;font-weight:700">$21.78</div></div><div class="small muted num" style="text-align:right">Subtotal $25.00<br>Loyalty reward −$5.00<br>Tax 8.875% $1.78</div></div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">${part(1, 'Dana Whitfield', 'Gets 10 points · 50 after', pill('success', 'Paid'))}${part(2, 'Luis Ortega', 'Gets 10 points · 297 after', pill('info', 'To pay'))}</div>
<div class="note info">${icon('info', 18, 'var(--info)')}<div>Each part earns points for the guest who pays it. A part without a phone number earns none. Points are added when the whole bill is paid. The reward was used before splitting, so both parts are lower.</div></div></div>`,
});

// ─── 7. Terminal: a refund ───────────────────────────────────────────────────
boards['terminal-loyalty-refund'] = terminal({
  title: 'Refund with points',
  crumb: `<span class="semi" style="color:var(--text)">‹ &nbsp;Bill #10482 · Refund</span>`,
  body: `<div style="flex:1;padding:20px;display:grid;grid-template-columns:1fr 420px;gap:20px;align-items:start"><div class="card" style="overflow:hidden">${table(
    [['Item'], ['Paid before tax', 'r'], ['Give back', 'r']],
    [
      [cell2('Lasagne', '$18.00, less $3.60 of the reward'), '$14.40', '<span class="semi">1 of 1</span>'],
      [cell2('Tiramisu', '$7.00, less $1.40 of the reward'), '$5.60', '0 of 1'],
    ],
  )}<div class="pad">${field('Reason', input('Food was cold', 'height:48px'))}</div></div>
<div class="card" style="padding:20px;display:flex;flex-direction:column;gap:16px"><div style="font-size:18px;font-weight:600">Give back</div>${rows([['Lasagne', '$14.40'], ['Tax', '$1.28'], ['Cash', '$15.68', true]])}<div class="sep"></div><div class="semi">Dana's points</div>${rows([['Now', '60'], ['Back from the reward', '+72'], ['Earned on the lasagne', '−15'], ['After', '117', true]])}<div class="small muted">Points used come back as points, never as money.</div><span class="btn p lg" style="justify-content:center">Refund $15.68</span></div></div>`,
});

// ─── 8. The receipt ──────────────────────────────────────────────────────────
const r = (a, b, strong) => `<div style="display:flex;justify-content:space-between;${strong ? 'font-weight:700;font-size:16px' : ''}"><span>${a}</span><span class="num">${b}</span></div>`;
const dash = '<div style="border-top:1px dashed var(--border);margin:4px 0"></div>';
boards['receipt-loyalty'] = terminal({
  title: 'Receipt with points',
  crumb: `<span class="semi" style="color:var(--text)">Bill #10482 · Paid</span>`,
  body: `<div style="flex:1;display:flex;justify-content:center;padding:20px;gap:24px"><div class="card" style="width:360px;padding:24px;display:flex;flex-direction:column;gap:7px"><div style="text-align:center;font-weight:700;font-size:17px">Nonna's Kitchen</div><div class="small muted" style="text-align:center">Camden High St · Dec 25, 2026, 13:20</div>${dash}${r('1 Lasagne', '$18.00')}${r('1 Tiramisu', '$7.00')}${dash}${r('Subtotal', '$25.00')}${r('Loyalty reward (100 points)', '−$5.00')}${r('Tax 8.875%', '$1.78')}${r('Total', '$21.78', true)}${dash}${r('Cash', '$25.00')}${r('Change', '$3.22')}${dash}${r('Points earned', '20')}${r('Points used', '100')}${r('Points left', '60', true)}<div class="small muted" style="text-align:center;margin-top:6px">Your points stay as long as you visit by Dec 25, 2027.</div></div>
<div style="width:320px;display:flex;flex-direction:column;gap:12px;padding-top:8px"><span class="btn p lg" style="justify-content:center">${icon('pr', 18)}Print receipt</span><span class="btn lg" style="justify-content:center">Done</span><div class="small muted">No name or phone number on the receipt.</div></div></div>`,
});
