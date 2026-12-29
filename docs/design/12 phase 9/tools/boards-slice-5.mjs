// The phase 9 boards, slice 5 (docs/phase-9-plan.md §8): the second currency on printed bills. Names and amounts are made up.
import { btn, card, field, hq, input, modal, muted, page, pill, rows, select, table } from './lib.mjs';

export const boards = {};
const note = (tone, label, t) => `<div class="card pad row" style="gap:10px;background:var(--${tone}-soft);border-color:transparent">${label ? pill(tone, label) : ''}<span>${t}</span></div>`;
const cols = (n, ...c) => `<div style="display:grid;grid-template-columns:${n};gap:16px;align-items:start">${c.join('')}</div>`;
const pad = (t) => `<div class="card pad" style="display:flex;flex-direction:column;gap:12px">${t}</div>`;
const stack = (t) => `<div style="display:flex;flex-direction:column;gap:16px">${t}</div>`;
const h2 = (t) => `<div class="h2">${t}</div>`;

const settings = (old) => `
${old ? note('warning', 'Old rate', 'The rate is from yesterday, 09:05. Type today’s rate, or the same one again if it is still right.') : ''}
${cols(
  '1.3fr 1fr',
  stack(`${pad(`<div class="row" style="justify-content:space-between">${h2('Rate')}${pill('success', 'On')}</div>${cols('1fr auto', field('Somali shillings (SOS) for $1.00', input('571.5')), `<div style="padding-top:26px">${btn('Save rate', 'p')}</div>`)}${muted('Set today at 09:05 by Ana Costa. Bills already printed keep their own rate.')}`)}
${pad(`${h2('On the bill')}${cols('1fr 1fr', field('Second currency', select('Somali shilling (SOS)')), field('Round to', select('100 shillings')))}<div class="row" style="gap:8px">${btn('Turn off')}${muted('Only for people who may change the business. Printed bills keep their line.')}</div>`)}
${note('info', 'Relay', 'Shoreditch prints without this line until its Relay has version 0.1.11.')}`),
  pad(`${h2('How it looks')}${rows([['Subtotal', '$53.00'], ['Tax 8.875%', '$4.70'], ['Total', '$57.70', true]])}<div style="text-align:right">about SOS 33,000 (rate 571.5)</div>${muted('A help for the guest only. Bills are paid in dollars, and the books, reports and the drawer stay in dollars.')}`),
)}
${card('Every rate', 'Nothing here is ever changed.', table([['When'], ['Who'], ['What'], ['Rate', 'r'], ['Round to', 'r']], [
  ['Jan 14, 09:05', 'Ana Costa', 'New rate', '571.5', '100'],
  ['Jan 13, 09:10', 'Ana Costa', 'Same rate again', '570', '100'],
  ['Jan 12, 11:32', 'Alex Morgan', 'Turned on', '570', '100'],
  ['Jan 12, 11:30', 'Alex Morgan', 'New rate', '570', '100'],
]))}`;
const screen = (body) => hq({ active: 'Settings', h: 850, crumb: 'Settings', title: 'Second currency', actions: '', body });
boards['second-currency'] = screen(settings(false));
boards['second-currency-jump'] = screen(`${settings(true)}${modal({
  title: 'Is 5,715 right?',
  sub: 'The last rate was 571.5. This one is 10 times as much.',
  body: rows([['A bill of $57.70, now', 'about SOS 33,000'], ['With this rate', 'about SOS 329,800', true]]),
  footer: `${btn('Change it')}${btn('Yes, save 5,715', 'p')}`,
})}`);

const mono = (t, s = '') => `<div style="${s}">${t}</div>`;
const line = (a, b, s = '') => `<div style="display:flex;justify-content:space-between;${s}"><span>${a}</span><span>${b}</span></div>`;
const rule = mono('-'.repeat(32), 'overflow:hidden;white-space:nowrap');
const paper = (caption, sub, second) => `<div style="display:flex;flex-direction:column;gap:12px;align-items:center"><div style="text-align:center"><div class="semi" style="font-size:16px">${caption}</div><div class="muted">${sub}</div></div>
<div style="width:310px;background:#fff;color:#111;padding:22px 18px;font-family:Consolas,'Courier New',monospace;font-size:14px;line-height:1.45;box-shadow:0 8px 24px rgba(15,23,42,.15)">
<div style="text-align:center">${mono('Nonna’s Kitchen', 'font-size:20px;font-weight:700')}${mono('Camden High St')}</div>${rule}
${mono('Order #10482 - Table 12')}${mono('Jan 14, 13:20')}${rule}
${line('2 x Margherita', '$25.00')}${line('1 x Diavola', '$14.00')}${line('2 x Peroni draft', '$14.00')}${rule}
${line('Subtotal', '$53.00')}${line('Tax 8.875%', '$4.70')}${line('Total', '$57.70', 'font-weight:700')}
${second ? mono(second, 'text-align:right') : ''}${rule}${line('Card', '$57.70')}${line('Paid', '$57.70', 'font-weight:700')}${rule}<div style="text-align:center">Thank you!</div></div></div>`;
boards['receipt-second-currency'] = page(
  'Receipts',
  `<div class="board" style="width:1194px;height:640px;flex-direction:column;gap:32px;padding:32px 48px"><div><div style="font-size:22px;font-weight:700">What the guest gets</div><div class="muted">The same bill on paper and on the till’s receipt screen. A second print has the same amount, whatever the rate is by then.</div></div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px">${paper('Printed on Jan 14', 'Rate that day: 571.5', 'about SOS 33,000 (rate 571.5)')}${paper('Printed again on Jan 21', 'Rate that day: 602', 'about SOS 33,000 (rate 571.5)')}${paper('Second currency off', 'As it always was', '')}</div></div>`,
);
