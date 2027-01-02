// The phase 9 boards, slice 3 (docs/phase-9-plan.md §6): write-off register and kitchen reprints. Names and amounts are made up.
import { bold, btn, card, cell2, choice, field, files, hq, input, link, modal, muted, order, page, pill, rows, select, sheet, table, terminal, tile } from './lib.mjs';

export const boards = {};
const tiles = (...t) => `<div class="tiles" style="display:grid;grid-template-columns:repeat(${t.length},1fr);gap:16px">${t.join('')}</div>`;
const note = (tone, label, t) => `<div class="card pad row" style="gap:10px;background:var(--${tone}-soft);border-color:transparent">${pill(tone, label)}<span>${t}</span></div>`;

// ─── write-offs ──────────────────────────────────────────────────────────────
const register = `
<div class="row" style="gap:10px">${select('Last 3 months')}${muted('Oct 1 – Dec 28, 2026 · all locations')}</div>
${tiles(tile('Written off', '$137.50', '4 debts given up'), tile('Undone', '−$60.00', '1 write-off'), tile('Cost', '$77.50', 'Written off, less undone'), tile('Waiting', '$20.00', '1 request'))}
${note('success', 'Matches', '$77.50 in this register and $15.00 typed by hand equal the $92.50 on <span class="num">6600 Guest credit written off</span>.')}
${card(
  'Waiting for a second person',
  'Nothing is written off until somebody else agrees.',
  table(
    [['Asked'], ['Customer'], ['Reason'], ['Asked by'], ['Amount', 'r'], ['', 'r']],
    [['Dec 27, 18:05', cell2(link('Dana Whitfield'), 'Owes $64.44'), 'Says the bill was wrong', 'Ana Costa', '$20.00', `<span class="row" style="justify-content:flex-end;gap:8px">${btn('Turn down')}${btn('Agree…', 'p')}</span>`]],
  ),
)}
${card(
  'Written off',
  'Each on its day in the books.',
  table(
    [['Day'], ['Customer'], ['Reason'], ['Asked by'], ['Agreed by'], ['Entry'], ['Amount', 'r']],
    [
      ['Dec 22', link('Lena Ortiz'), 'Moved away, no answer', cell2('Ana Costa', 'Dec 20, 17:12'), cell2('Alex Morgan', 'Dec 22, 10:30'), link('JE-000415'), '$40.00'],
      ['Nov 30', link('Marc Duval'), 'Not worth chasing', cell2('Alex Morgan', 'Nov 30, 09:14'), pill('warning', 'Own approval'), link('JE-000371'), '$12.50'],
      ['Nov 18', 'Deleted customer', 'Business closed', cell2('Alex Morgan', 'Nov 18, 16:40'), muted('No second person'), link('JE-000340'), '$25.00'],
      ['Nov 9', cell2(link('Bright Dental Ltd'), 'Write-off of Nov 5 undone: they paid'), '', '', cell2('Undone by Alex Morgan', 'Nov 9, 11:02'), link('JE-000322'), '−$60.00'],
      ['Nov 5', link('Bright Dental Ltd'), 'No answer for 90 days', cell2('Ana Costa', 'Nov 4, 12:20'), cell2('Alex Morgan', 'Nov 5, 08:55'), link('JE-000311'), '$60.00'],
      bold(['Total', '', '', '', '', '', '$77.50']),
    ],
  ),
)}
${card('Turned down or taken back', 'Nothing was posted for these.', table([['Asked'], ['Customer'], ['Reason'], ['Asked by'], ['Answer'], ['Amount', 'r']], [['Oct 14', link('Dana Whitfield'), 'Late', 'Ana Costa', cell2('Turned down by Alex Morgan', '“She pays on Friday”'), '$35.00']]))}`;
boards['write-off-register'] = hq({ active: 'Reports', h: 1290, crumb: 'Reports · Finance', title: 'Write-off register', actions: files, body: register });

/** Dana's page; `waiting`: with a request that nobody has answered yet. */
const profile = (waiting) => `
${waiting ? note('warning', 'Waiting', 'Ana Costa asked to write off <b class="num">$20.00</b> on Dec 27: “Says the bill was wrong”. Somebody else has to agree. <a style="color:var(--primary)">Take it back</a>') : ''}
${tiles(tile('Owes', '$64.44', '$20.00 of it late'), tile('Limit', '$300.00', 'Due after 14 days'), tile('Visits', '18', 'Last on Dec 4'))}
${card(
  'Payments, write-offs and credit paid back',
  '',
  table(
    [['Day'], ['What'], ['By'], ['Amount', 'r']],
    [
      ...(waiting ? [[muted('Dec 27'), cell2('Write-off asked for', 'Not counted yet'), 'Ana Costa', muted('$20.00')]] : []),
      ['Dec 20', 'Paid by bank', 'Alex Morgan', '$100.00'],
    ],
  ),
)}`;
const customer = (body, over, action = btn('Write off…')) =>
  hq({ active: 'CRM', crumb: 'Customers', title: 'Dana Whitfield', actions: `${btn('Statement')}${action}${btn('Record a payment', 'p')}`, body: `${body}${over}` });
boards['write-off-waiting'] = customer(profile(true), '', '');
boards['write-off-ask'] = customer(
  profile(false),
  modal({
    title: 'Ask to write off a debt',
    sub: 'Dana Whitfield owes $64.44.',
    body: `${field('Amount', input('20.00'))}${field('Why', input('Says the bill was wrong'))}${muted('Nothing changes yet. Somebody else who may write off debts has to agree.')}`,
    footer: `${btn('Cancel')}${btn('Ask', 'p')}`,
  }),
);
boards['write-off-decide'] = hq({
  active: 'Reports',
  crumb: 'Reports · Finance',
  title: 'Write-off register',
  actions: files,
  body: `${register.split('<div class="card" style="overflow:hidden"')[0]}${modal({
    title: 'Write off $20.00 for Dana Whitfield?',
    sub: 'Ana Costa asked on Dec 27: “Says the bill was wrong”.',
    body: `${rows([['Owes now', '$64.44'], ['Written off', '−$20.00'], ['Still owes', '$44.44', true]])}${muted('Posts today: 6600 Guest credit written off $20.00, against 1050 Owed by guests. It can be undone.')}`,
    footer: `${btn('Cancel')}${btn('Turn down…')}${btn('Write off $20.00', 'p')}`,
  })}`,
});
boards['write-off-own'] = customer(
  profile(false),
  modal({
    title: 'Write off a debt',
    sub: 'Dana Whitfield owes $64.44.',
    body: `${field('Amount', input('20.00'))}${field('Why', input('Says the bill was wrong'))}<div class="card pad" style="background:var(--warning-soft);border-color:transparent"><b>Nobody else can agree to this.</b> You are the only one who may write off debts, so it posts at once. The register marks it “Own approval”.</div>`,
    footer: `${btn('Cancel')}${btn('Write off $20.00', 'p')}`,
  }),
);

// ─── kitchen reprints ────────────────────────────────────────────────────────
boards['kitchen-reprints'] = hq({
  active: 'Reports',
  h: 1080,
  crumb: 'Reports · Operations',
  title: 'Kitchen reprints',
  actions: `${select('All locations')}${files}`,
  body: `
<div class="row" style="gap:10px">${select('Last 7 days')}${muted('Dec 22 – Dec 28, 2026')}</div>
${tiles(tile('Printed again', '5', 'Of 412 tickets'), tile('Had printed before', '3', 'Could be made twice'), tile('Printed late', '2', 'The printer was off'))}
${note('info', 'Not listed', 'Soho has no Relay, so it has no kitchen printer. Shoreditch needs the newest Relay version.')}
${card('By person', '', table([['Who'], ['Had printed before', 'r'], ['Printed late', 'r']], [['Marco Rossi', '2', '–'], ['Priya Shah', '1', '–'], ['Ana Costa', '–', '2']]))}
${card(
  'Every ticket',
  'Click an order to see it.',
  table(
    [['Time'], ['Order'], ['Station and items'], ['Reason'], ['Who'], ['Where'], ['']],
    [
      ['Dec 28, 12:52', cell2(link('#10482'), 'Table 12'), cell2('Pizza', '2 × Margherita, 1 × Diavola'), 'Ticket lost', cell2('Marco Rossi', 'Bar tablet'), 'Camden High St', pill('warning', 'Reprint')],
      ['Dec 27, 20:31', cell2(link('#10455'), 'Table 4'), cell2('Grill', '1 × Ribeye'), 'Did not print', cell2('Ana Costa', 'Venue PC'), 'Camden High St', pill('info', 'Printed late')],
      ['Dec 27, 20:31', cell2(link('#10457'), 'Takeaway'), cell2('Grill', '2 × Burger'), 'Did not print', cell2('Ana Costa', 'Venue PC'), 'Camden High St', pill('info', 'Printed late')],
      ['Dec 26, 13:08', cell2(link('#10421'), 'Table 9'), cell2('Pizza', '1 × Funghi'), 'Cannot be read', cell2('Priya Shah', 'Floor tablet'), 'Camden High St', pill('warning', 'Reprint')],
      ['Dec 24, 18:40', cell2(link('#10377'), 'Table 2'), cell2('Bar', '4 × Aperol spritz'), 'Kitchen asked', cell2('Marco Rossi', 'Bar tablet'), 'Camden High St', pill('warning', 'Reprint')],
    ],
  ),
)}`,
});

const big = (t, kind = '') => btn(t, `${kind} lg`);
boards['terminal-print-again'] = terminal({
  title: 'Print again',
  body: order({
    lines: [
      { qty: 2, name: 'Margherita', price: '$25.00' },
      { qty: 1, name: 'Diavola', price: '$14.00' },
      { qty: 2, name: 'Peroni draft', price: '$14.00' },
    ],
    totals: [['Subtotal', '$53.00'], ['Tax 8.875%', '$4.70'], ['Total', '$57.70', 'total']],
    pay: '$57.70',
  }),
  over: sheet({
    w: 720,
    head: `<div style="font-size:20px;font-weight:600">Print the ticket again</div><div class="muted">Table 12 · #10482 · Pizza, sent at 12:44</div>`,
    body: `<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad" style="background:var(--muted);border-color:transparent;font-size:16px"><div>2 × Margherita</div><div>1 × Diavola</div></div>
<div class="semi" style="font-size:16px">Why?</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${choice({ name: 'Ticket lost', sub: '', on: true })}${choice({ name: 'Cannot be read', sub: '' })}${choice({ name: 'Printer problem', sub: '' })}${choice({ name: 'Kitchen asked', sub: '' })}</div>
${choice({ name: 'Another reason…', sub: '' })}
<div class="muted">The paper says REPRINT, so nothing is made twice. Your name and the reason are kept.</div></div>`,
    footer: `${big('Cancel')}${big('Print again', 'p')}`,
  }),
});

const mono = (t, s = '') => `<div style="${s}">${t}</div>`;
const paper = (caption, mark, sub, who) => `<div style="display:flex;flex-direction:column;gap:12px;align-items:center"><div class="semi" style="font-size:16px">${caption}</div>
<div style="width:300px;background:#fff;color:#111;padding:22px 18px;font-family:Consolas,'Courier New',monospace;font-size:14px;line-height:1.45;box-shadow:0 8px 24px rgba(15,23,42,.15)">
${mark ? `<div style="background:#111;color:#fff;text-align:center;padding:8px;margin-bottom:10px">${mono(mark, 'font-size:24px;font-weight:700;line-height:1.2')}${mono(sub)}</div><div style="text-align:center;margin-bottom:10px">${who}</div>` : ''}
<div style="text-align:center">${mono('PIZZA', 'font-weight:700')}${mono('#10482 Table 12', 'font-size:22px;font-weight:700')}${mono('Marco Rossi - Sent 12:44')}</div>
${mono('-'.repeat(32), 'overflow:hidden;white-space:nowrap')}${mono('MAINS', 'font-weight:700')}${mono('2 x Margherita', 'font-size:20px')}${mono('1 x Diavola', 'font-size:20px')}${mono('&nbsp;&nbsp;&nbsp;+ Burrata')}${mono('-'.repeat(32), 'overflow:hidden;white-space:nowrap')}
</div></div>`;
boards['kitchen-reprint-paper'] = page(
  'Kitchen tickets',
  `<div class="board" style="width:1194px;height:620px;flex-direction:column;gap:32px;padding:32px 48px"><div><div style="font-size:22px;font-weight:700">What the kitchen gets</div><div class="muted">The first ticket, the same one printed again, and one the printer missed.</div></div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px;align-items:start">${paper('First time')}${paper('Printed again', 'REPRINT', 'do not make twice', 'Marco Rossi 12:52 - Ticket lost')}${paper('Printer was off', 'PRINTED LATE', 'was not printed before', 'Ana Costa 13:05 - Did not print')}</div></div>`,
);
