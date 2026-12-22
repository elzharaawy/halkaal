// The staff and payroll boards (docs/phase-6-plan.md §9). One entry per PNG; render.mjs writes them.
import {
  block,
  btn,
  cell2,
  field,
  filter,
  hq,
  ico,
  icon,
  input,
  modal,
  ok,
  pill,
  select,
  table,
  tablet,
  tabs,
  tile,
  warnRow,
  who,
} from './lib.mjs';

export const boards = {};

const HR_TABS = ['Staff', 'Rota', 'Timesheets', 'Leave', 'Payroll'];
const STAFF_TABS = ['Details', 'Job roles & pay', 'Time', 'Leave'];
const note = (tone, text, ic = tone === 'warning' ? 'warn' : 'info') =>
  `<div class="note ${tone}">${icon(ic, 18, `var(--${tone === 'info' ? 'info' : tone})`)}<div>${text}</div></div>`;

// ─── 1. Staff list (slice 1) ────────────────────────────────────────────────
boards['staff-list'] = hq({
  active: 'HR',
  crumb: 'HR',
  title: 'Staff',
  actions: `${btn('All locations', '', 'down')}${btn('Job roles', '')}${btn('Add staff member', 'p', 'plus')}`,
  body: `
${tabs(HR_TABS, 'Staff')}
<div class="row" style="justify-content:space-between">${filter(['Active', 'Leaving', 'Left', 'All'], 'Active')}<span class="muted">14 people · 11 hourly · 3 salaried</span></div>
<div class="card" style="overflow:hidden">${table(
    [['Name'], ['Job roles'], ['Location'], ['Pay'], ['Type'], ['Started'], ['Sign-in'], ['']],
    [
      [who('Marco Rossi'), 'Server · Bartender', 'Camden High St', '$12.50 / h', 'Hourly · tipped', 'Mar 3, 2025', pill('success', 'PIN'), '›'],
      [who('Giulia Bianchi', 'var(--info)'), 'Server', 'Camden High St', '$12.50 / h', 'Hourly · tipped', 'Jun 9, 2025', pill('success', 'PIN'), '›'],
      [who('Sam Okafor', 'var(--warning)'), 'Line cook', 'Camden High St', '$21.00 / h', 'Hourly', 'Jan 13, 2026', pill('success', 'PIN'), '›'],
      [who('Priya Shah', 'var(--success)'), 'Host · Server', 'Brooklyn Heights', '$16.50 / h', 'Hourly', 'Aug 4, 2026', pill('warning', 'No PIN'), '›'],
      [who('Leo Martin', 'var(--danger)'), 'Sous chef', 'Camden High St', '$62,000 / yr', 'Salaried · exempt', 'Feb 1, 2024', pill('success', 'PIN'), '›'],
      [who('Ana Costa', 'var(--text-muted)'), 'Manager', 'Camden High St', '$58,000 / yr', 'Salaried · exempt', 'Nov 20, 2023', pill('success', 'PIN + email'), '›'],
    ],
  )}</div>
<div class="sub">Pay is shown to owners and payroll admins only. Tax forms, Social Security numbers and bank details are kept by the payroll provider, never in Tably.</div>`,
});

// ─── 2. Staff profile: job roles and pay (slice 1) ──────────────────────────
boards['staff-profile'] = hq({
  active: 'HR',
  crumb: 'HR · Staff',
  title: 'Marco Rossi',
  actions: `${btn('Mark as leaving', '')}${btn('Save changes', 'p')}`,
  body: `
${tabs(STAFF_TABS, 'Job roles & pay')}
<div style="display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:16px;align-items:start">
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card" style="overflow:hidden"><div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">Job roles and pay rates</span>${btn('Add job role', '', 'plus')}</div>${table(
    [['Job role'], ['Rate', 'r'], ['Since'], ['Tipped'], ['Default'], ['']],
    [
      ['Server', '$12.50 / h', 'Jan 1, 2026', pill('info', 'Tipped'), pill('success', 'Default'), 'Change rate'],
      ['Bartender', '$14.00 / h', 'Jan 1, 2026', pill('info', 'Tipped'), '', 'Change rate'],
    ],
  )}</div>
<div class="card" style="overflow:hidden"><div class="pad h2" style="border-bottom:1px solid var(--border)">Rate history</div>${table(
    [['Job role'], ['Rate', 'r'], ['From'], ['To'], ['Changed by']],
    [
      ['Server', '$12.50 / h', 'Jan 1, 2026', '–', 'Ana Costa'],
      ['Server', '$11.00 / h', 'Mar 3, 2025', 'Dec 31, 2025', 'Ana Costa'],
      ['Bartender', '$14.00 / h', 'Jan 1, 2026', '–', 'Ana Costa'],
    ],
  )}</div>
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="h2">Employment</div>
${field('Type', select('Hourly'))}
${field('Works at', select('Camden High St'))}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('Started', input('Mar 3, 2025'))}${field('Leaving on', input('<span class="muted">—</span>'))}</div>
${field('Payroll id', input('GUS-10482'), 'The employee id at Gusto, so hours reach the right person.')}
${note('info', 'A new rate applies from the day you choose. Shifts before it keep the old rate.')}
</div>
</div>`,
});

// ─── 3. Job roles and labour settings per location (slice 1) ────────────────
boards['labour-settings'] = hq({
  active: 'Settings',
  crumb: 'Settings · Locations',
  title: 'Labour rules: Venice Beach',
  actions: btn('Save', 'p'),
  body: `
${tabs(['Details', 'Labour rules', 'Tables', 'Devices'], 'Labour rules')}
${note('warning', '<span class="semi">California has its own overtime rules that Tably does not calculate yet</span> (over 8 hours in a day, over 12 at double time, the seventh day in a row). Hours here are split by the federal rule only: check overtime with your payroll provider before you pay.')}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start">
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="h2">Where and when</div>
${field('State', select('California'), 'Decides which overtime and minimum wage rules apply.')}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('Work week starts', select('Monday'))}${field('Overtime rule', select('Federal: over 40 h a week'))}</div>
${field('Rounding of clock times', select('None (exact minutes)'))}
${field('Unpaid break', select('Clocked by staff'), 'Or an automatic unpaid break after a number of hours, shown as automatic on the timesheet.')}
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="h2">Minimum wage</div>
${table(
  [['From'], ['Minimum', 'r'], ['Tipped minimum', 'r']],
  [
    ['Jan 1, 2027', '$16.90 / h', '$16.90 / h'],
    ['Jan 1, 2026', '$16.50 / h', '$16.50 / h'],
  ],
)}
${btn('Add a new rate', '', 'plus')}
<div class="sub">Typed by you from your state's notice. Tably warns when a pay rate is below it; it does not decide what is lawful.</div>
</div>
</div>`,
});

// ─── 4. Rota week (slice 5) ─────────────────────────────────────────────────
const day = (d) => `<th style="text-align:center">${d}</th>`;
const row = (name, cells, hours) =>
  `<tr><td style="white-space:nowrap">${who(name)}<div class="sub" style="margin-left:38px">${hours}</div></td>${cells
    .map((c) => `<td style="padding:6px;vertical-align:top;min-width:120px">${c}</td>`)
    .join('')}</tr>`;
boards['rota-week'] = hq({
  active: 'HR',
  crumb: 'HR',
  title: 'Rota: Dec 21 – Dec 27',
  actions: `${btn('Camden High St', '', 'down')}${btn('Copy last week', '')}${btn('Publish', 'p')}`,
  body: `
${tabs(HR_TABS, 'Rota')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Planned hours', '412.5', '3 people near overtime')}
${tile('Labour cost', '$9,840.00', 'Pay rates and overtime, before payroll taxes')}
${tile('Forecast sales', '$34,200.00', 'Same week last year')}
${tile('Labour %', '28.8%', 'Target 30%')}
</div>
<div class="card" style="overflow:hidden"><table><thead><tr><th>Staff</th>${['Mon 21', 'Tue 22', 'Wed 23', 'Thu 24', 'Fri 25', 'Sat 26', 'Sun 27'].map(day).join('')}</tr></thead><tbody>
${row('Marco Rossi', [block('11:00–19:00', 'Server'), '', block('16:00–23:00', 'Bartender', 'success'), block('16:00–23:00', 'Server'), '', block('11:00–23:00', 'Server', 'warning', 'outline:1px dashed var(--warning)'), block('11:00–17:00', 'Server')], '40.5 h · overtime from Sat')}
${row('Giulia Bianchi', ['', block('11:00–19:00', 'Server'), block('11:00–19:00', 'Server'), '', '', block('16:00–23:30', 'Server'), block('16:00–22:00', 'Server')], '29.5 h')}
${row('Sam Okafor', [block('09:00–17:00', 'Line cook', 'danger'), block('09:00–17:00', 'Line cook', 'danger'), '', block('14:00–22:00', 'Line cook', 'danger'), '', block('14:00–22:30', 'Line cook', 'danger'), ''], '32.5 h')}
${row('Priya Shah', ['', '', '<div class="pill muted">Leave · PTO</div>', '<div class="pill muted">Leave · PTO</div>', '', block('17:00–22:00', 'Host', 'info'), block('17:00–22:00', 'Host', 'info')], '10 h · on leave Wed–Thu')}
<tr><td class="muted">Open shifts</td><td></td><td></td><td></td><td></td><td>${block('Closed', 'Christmas Day', 'muted' === 'x' ? 'info' : 'info', 'background:var(--muted);border-color:var(--border)')}</td><td>${block('18:00–23:00', 'Bartender · open', 'success', 'outline:1px dashed var(--success)')}</td><td></td></tr>
</tbody></table></div>
<div class="sub">Drag to move a shift, drag its edge to change the time. Staff see the week on the terminal once it is published. Costs are totals: each person's rate is not shown here.</div>`,
});

// ─── 5. Terminal: clock in (slice 2) ────────────────────────────────────────
boards['terminal-clock'] = tablet({
  crumb: 'Camden High St',
  title: 'Hello, Marco',
  body: `
<div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;flex:1">
<div class="card" style="padding:28px;display:flex;flex-direction:column;gap:18px">
<div class="row" style="gap:10px">${ico('clock', 24, 'var(--primary)')}<span style="font-size:20px;font-weight:600">You are not clocked in</span></div>
<div class="muted">Today on the rota: <span class="semi" style="color:var(--text)">11:00 – 19:00 · Server</span></div>
<div class="label" style="margin:0">Clock in as</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
<span class="btn lg" style="justify-content:center;border-color:var(--primary);background:var(--primary-soft);color:var(--primary)">Server</span>
<span class="btn lg" style="justify-content:center">Bartender</span>
</div>
<span class="btn p lg" style="justify-content:center">${ico('clock', 20, '#fff')}Clock in at 10:56</span>
<div class="sub">Four minutes early: that is fine. Your manager sees it on the timesheet.</div>
</div>
<div class="card" style="padding:28px;display:flex;flex-direction:column;gap:14px">
<div style="font-size:18px;font-weight:600">My week</div>
${[
  ['Mon 21', '11:00 – 19:00', 'Server', 'Today'],
  ['Wed 23', '16:00 – 23:00', 'Bartender', ''],
  ['Thu 24', '16:00 – 23:00', 'Server', ''],
  ['Sat 26', '11:00 – 23:00', 'Server', ''],
  ['Sun 27', '11:00 – 17:00', 'Server', ''],
]
  .map(
    ([d, t, r, tag]) =>
      `<div class="row" style="justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--border)"><span class="semi" style="width:70px">${d}</span><span class="num grow">${t}</span><span class="muted">${r}</span>${tag ? pill('info', tag) : ''}</div>`,
  )
  .join('')}
<div class="sub">40.5 hours planned. Ask your manager to change a shift.</div>
</div>
</div>`,
});

// ─── 6. Timesheets (slice 4) ────────────────────────────────────────────────
boards['timesheets'] = hq({
  active: 'HR',
  crumb: 'HR',
  title: 'Timesheets: Dec 15 – Dec 21',
  actions: `${btn('Camden High St', '', 'down')}${btn('Export CSV', '')}${btn('Approve 9 timesheets', 'p', 'check')}`,
  body: `
${tabs(HR_TABS, 'Timesheets')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Hours worked', '398.25', 'Rota: 404.0 h')}
${tile('Overtime', '6.75 h', 'Federal rule: over 40 h a week')}
${tile('Gross pay estimate', '$8,912.40', 'Before payroll taxes; Gusto calculates the real amount')}
${tile('Needs a look', '3', 'Missed breaks, edits waiting')}
</div>
<div class="card" style="overflow:hidden">${table(
    [['Staff'], ['Shifts', 'r'], ['Regular', 'r'], ['Overtime', 'r'], ['Breaks'], ['Gross estimate', 'r'], ['Tips', 'r'], ['Status'], ['']],
    [
      [who('Marco Rossi'), '6', '40.00', '4.25', ok('Taken'), '$579.69', '$842.10', pill('warning', '1 edit to approve'), '›'],
      [who('Giulia Bianchi', 'var(--info)'), '5', '36.50', '0.00', ok('Taken'), '$456.25', '$790.35', pill('success', 'Ready'), '›'],
      [who('Sam Okafor', 'var(--warning)'), '5', '40.00', '2.50', warnRow('Missed 1'), '$918.75', '$0.00', pill('warning', 'Missed break'), '›'],
      [who('Priya Shah', 'var(--success)'), '3', '18.75', '0.00', ok('Taken'), '$309.38', '$55.80', pill('success', 'Approved'), '›'],
    ],
  )}</div>
<div class="card" style="overflow:hidden"><div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">Marco Rossi · edit waiting</span><span class="row">${btn('Reject')}${btn('Approve edit', 'p')}</span></div>${table(
    [['Shift'], ['Clocked'], ['Changed to'], ['Reason'], ['By']],
    [['Thu Dec 18 · Server', '16:02 – <span class="muted">no clock out</span>', '16:02 – 23:10', 'Forgot to clock out; closed the bar', 'Marco Rossi']],
  )}</div>
<div class="sub">Approving locks the week's timesheets for payroll. Changes after that are new edits with a reason, kept on record.</div>`,
});

// ─── 7. Leave (slice 6) ─────────────────────────────────────────────────────
boards['leave'] =
  hq({
    active: 'HR',
    crumb: 'HR',
    title: 'Leave',
    actions: `${btn('Camden High St', '', 'down')}${btn('Request leave', 'p', 'plus')}`,
    body: `
${tabs(HR_TABS, 'Leave')}
<div class="card" style="overflow:hidden"><div class="pad h2" style="border-bottom:1px solid var(--border)">Waiting for approval</div>${table(
      [['Staff'], ['Type'], ['When'], ['Hours', 'r'], ['Balance after', 'r'], ['Clashes'], ['']],
      [
        [who('Giulia Bianchi', 'var(--info)'), 'Paid time off', 'Dec 29 – Dec 31', '24.00', '16.00 h', warnRow('2 rota shifts'), `<span class="row">${btn('Reject')}${btn('Approve', 'p')}</span>`],
        [who('Sam Okafor', 'var(--warning)'), 'Sick', 'Dec 19', '8.00', 'From Gusto', '–', `<span class="row">${btn('Reject')}${btn('Approve', 'p')}</span>`],
      ],
    )}</div>
<div class="card" style="overflow:hidden"><div class="pad h2" style="border-bottom:1px solid var(--border)">Balances</div>${table(
      [['Staff'], ['Paid time off', 'r'], ['Taken this year', 'r'], ['Sick (from Gusto)', 'r']],
      [
        [who('Marco Rossi'), '32.00 h', '16.00 h', '24.00 h'],
        [who('Giulia Bianchi', 'var(--info)'), '40.00 h', '8.00 h', '18.50 h'],
        [who('Sam Okafor', 'var(--warning)'), '12.00 h', '28.00 h', '9.25 h'],
      ],
    )}</div>
<div class="sub">Paid time off follows the policy you set. Sick leave the law requires is kept by Gusto and shown here as it last reported it.</div>`,
  }).replace(
    '</div></div>\n</body>',
    `${modal({
      title: 'Request leave',
      sub: 'For Giulia Bianchi · Camden High St',
      body: `${field('Type', select('Paid time off · 40.00 h left'))}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">${field('From', input('Dec 29, 2026'))}${field('To', input('Dec 31, 2026'))}</div>
${field('Hours', input('24.00'), 'Three rota shifts of 8 hours. Change it for part days.')}
${field('Note (optional)', input('Family visit'))}
${note('warning', 'She is on the rota on Dec 30 and Dec 31. Approving takes her off those shifts; they become open shifts.')}`,
      footer: `${btn('Cancel')}${btn('Send request', 'p')}`,
      w: 500,
    })}</div></div>\n</body>`,
  );

// ─── 8. Pay run (slice 7) ───────────────────────────────────────────────────
boards['pay-run'] = hq({
  active: 'HR',
  crumb: 'HR · Payroll',
  title: 'Pay run: Dec 8 – Dec 21',
  actions: `${btn('Download Gusto file', '', 'down')}${btn('Import Gusto results', '')}${btn('Post to the books', 'p', 'check')}`,
  body: `
${tabs(HR_TABS, 'Payroll')}
<div class="row" style="gap:24px">
${['Timesheets approved', 'Sent to Gusto', 'Results imported', 'Posted']
  .map((s, i) => `<span class="row" style="gap:8px">${i < 3 ? icon('check', 18, 'var(--success)') : `<span style="width:18px;height:18px;border-radius:50%;border:2px solid var(--border)"></span>`}<span class="${i < 3 ? 'semi' : 'muted'}">${s}</span></span>`)
  .join(`<span class="muted">—</span>`)}
</div>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Gross pay', '$17,904.12', 'Gusto · Tably estimated $17,903.80')}
${tile('Employer taxes', '$1,432.33', 'Social Security, Medicare, FUTA, SUTA')}
${tile('Card tips paid', '$3,218.40', 'Closes 2200 Tips payable')}
${tile('From the bank', '$22,554.85', 'Pay date Dec 26 · 1100')}
</div>
<div class="card" style="overflow:hidden">${table(
    [['Staff'], ['Hours', 'r'], ['Overtime', 'r'], ['Tably estimate', 'r'], ['Gusto gross', 'r'], ['Tips', 'r'], ['Net pay', 'r'], ['']],
    [
      [who('Marco Rossi'), '80.00', '4.25', '$1,079.69', '$1,079.69', '$1,612.50', '$2,301.04', ok('')],
      [who('Giulia Bianchi', 'var(--info)'), '72.50', '0.00', '$906.25', '$906.25', '$1,402.00', '$2,011.88', ok('')],
      [who('Sam Okafor', 'var(--warning)'), '80.00', '2.50', '$1,758.75', '$1,759.07', '$0.00', '$1,402.30', warnRow('$0.32 apart')],
    ],
  )}</div>
<div class="note info">${icon('info', 18, 'var(--info)')}<div>Posts on Dec 26: Wages +$17,904.12 · Employer payroll taxes +$1,432.33 · Tips payable −$3,218.40 · Bank −$22,554.85. Gusto's numbers are the ones posted; a difference from Tably's estimate is shown, not changed.</div></div>`,
});

// ─── 9. Labour report (slice 8) ─────────────────────────────────────────────
boards['labour-report'] = hq({
  active: 'Reports',
  crumb: 'Reports',
  title: 'Labour',
  actions: `${btn('All locations', '', 'down')}${btn('Export CSV', 'p')}`,
  body: `
${filter(['This week', 'Last week', 'This month', 'Last month', 'Custom…'], 'Last week')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Labour cost', '$9,612.40', 'Gross pay estimate, Dec 15 – Dec 21')}
${tile('Net sales', '$33,480.20', 'From the books')}
${tile('Labour %', '28.7%', 'Target 30%')}
${tile('Sales per labour hour', '$84.07', '398.25 hours')}
</div>
<div class="card" style="overflow:hidden">${table(
    [['Job role'], ['Hours', 'r'], ['Overtime', 'r'], ['Cost', 'r'], ['% of sales', 'r'], ['Rota hours', 'r'], ['Difference', 'r']],
    [
      ['Server', '182.50', '4.25', '$2,327.19', '7.0%', '180.0', '+2.50'],
      ['Bartender', '44.00', '0.00', '$616.00', '1.8%', '46.0', '−2.00'],
      ['Line cook', '120.00', '2.50', '$2,598.75', '7.8%', '126.0', '−6.00'],
      ['Host', '18.75', '0.00', '$309.38', '0.9%', '20.0', '−1.25'],
      ['Salaried', '–', '–', '$3,760.88', '11.2%', '–', '–'],
    ],
  )}</div>
<div class="sub">Hourly cost from approved time and pay rates; salaried staff at their yearly pay spread over the weeks. Payroll taxes come from Gusto once a pay run is posted.</div>`,
});
