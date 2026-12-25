// Shared pieces for the inventory boards: the HQ shell of the launch screens (sidebar, top bar), tiles, pills, tables.
export const TOKENS = `:root{--background:#F8FAFC;--surface:#FFFFFF;--muted:#F1F5F9;--border:#E2E8F0;--text:#0F172A;--text-muted:#64748B;--primary:#0F766E;--primary-soft:#CCFBF1;--on-primary:#FFFFFF;--success:#15803D;--success-soft:#DCFCE7;--warning:#B45309;--warning-soft:#FEF3C7;--danger:#DC2626;--danger-soft:#FEE2E2;--info:#2563EB;--info-soft:#DBEAFE}`;

const CSS = `${TOKENS}
*{box-sizing:border-box}body{margin:0}
a{color:var(--primary);text-decoration:none}button{font:inherit;cursor:pointer}
.num{font-variant-numeric:tabular-nums}
.board{position:relative;background:var(--background);color:var(--text);font-family:Inter,"Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.4;display:flex;overflow:hidden}
.nav{width:256px;flex:none;display:flex;flex-direction:column;gap:4px;padding:16px;background:var(--surface);border-right:1px solid var(--border)}
.nav a{display:flex;align-items:center;gap:10px;height:38px;padding:0 12px;border-radius:8px;color:var(--text);font-weight:500}
.nav a.on{background:var(--primary-soft);color:var(--primary);font-weight:600}
.main{flex:1;min-width:0;display:flex;flex-direction:column}
.top{height:64px;flex:none;display:flex;align-items:center;gap:12px;padding:0 24px;background:var(--surface);border-bottom:1px solid var(--border)}
.crumb{font-size:12px;color:var(--text-muted)}.title{font-size:20px;font-weight:600;line-height:1.2}
.search{display:flex;align-items:center;gap:8px;width:280px;height:36px;padding:0 12px;border:1px solid var(--border);border-radius:8px;color:var(--text-muted);background:var(--surface)}
.chip{display:flex;align-items:center;gap:6px;height:36px;padding:0 12px;border-radius:999px;background:var(--success-soft);color:var(--success);font-weight:500}
.iconbtn{width:36px;height:36px;border:1px solid var(--border);border-radius:8px;background:var(--surface);display:flex;align-items:center;justify-content:center}
.avatar{width:36px;height:36px;border-radius:50%;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:13px}
.content{flex:1;min-height:0;padding:24px;display:flex;flex-direction:column;gap:16px;overflow:hidden}
.row{display:flex;align-items:center;gap:12px}.grow{flex:1;min-width:0}
.muted{color:var(--text-muted)}.small{font-size:12px}.semi{font-weight:600}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px}
.pad{padding:16px}.h2{font-size:16px;font-weight:600}
.tiles{display:grid;gap:16px}
.tile{padding:16px 20px;display:flex;flex-direction:column;gap:4px}
.tile .v{font-size:28px;font-weight:600;line-height:1.15}
.tile .l{color:var(--text-muted)}
.btn{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 14px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);font-weight:500;white-space:nowrap}
.btn.p{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.btn.d{background:var(--danger);border-color:var(--danger);color:#fff}
.btn.lg{height:56px;padding:0 24px;font-size:16px;border-radius:10px}
.btn.off{opacity:.5}
.pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap}
.pill:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.pill.success{background:var(--success-soft);color:var(--success)}.pill.warning{background:var(--warning-soft);color:var(--warning)}
.pill.danger{background:var(--danger-soft);color:var(--danger)}.pill.info{background:var(--info-soft);color:var(--info)}
.pill.muted{background:var(--muted);color:var(--text-muted)}
.filter{display:flex;gap:8px}.filter span{white-space:nowrap;height:34px;padding:0 14px;display:flex;align-items:center;border-radius:999px;border:1px solid var(--border);background:var(--surface);font-weight:500}
.filter span.on{background:var(--primary-soft);border-color:var(--primary);color:var(--primary)}
.tabs{display:flex;gap:24px;border-bottom:1px solid var(--border)}
.tabs span{padding:8px 0 10px;font-weight:500;color:var(--text-muted);border-bottom:2px solid transparent;margin-bottom:-1px}
.tabs span.on{color:var(--primary);border-color:var(--primary);font-weight:600}
table{width:100%;border-collapse:collapse}
th{font-size:12px;font-weight:500;color:var(--text-muted);text-align:left;padding:10px 16px;background:var(--background);border-bottom:1px solid var(--border);white-space:nowrap}
td{padding:11px 16px;border-bottom:1px solid var(--border);white-space:nowrap}
tr:last-child td{border-bottom:0}
th.r,td.r{text-align:right}
.sub{font-size:12px;color:var(--text-muted)}
.input{height:40px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface);display:flex;align-items:center;gap:8px;min-width:0}
.input.lg{height:56px;font-size:20px;border-radius:10px}
.label{font-size:13px;font-weight:500;margin-bottom:6px}
.note{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:10px;font-size:13px}
.note.info{background:var(--info-soft);color:var(--text)}.note.warning{background:var(--warning-soft)}.note.danger{background:var(--danger-soft)}.note.success{background:var(--success-soft)}
.bar{height:8px;border-radius:4px;background:var(--muted);overflow:hidden}.bar i{display:block;height:100%;background:var(--primary)}
.sep{height:1px;background:var(--border)}
.kv{display:grid;grid-template-columns:1fr auto;gap:8px 16px}
.ann{position:absolute;max-width:260px;padding:8px 10px;border-radius:8px;background:var(--text);color:#fff;font-size:12px;line-height:1.35}
`;

const I = {
  ops: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
  menus: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  inv: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  buy: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  rep: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  crm: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  hr: '<rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  fin: '<line x1="3" x2="21" y1="22" y2="22"/><line x1="6" x2="6" y1="18" y2="11"/><line x1="10" x2="10" y1="18" y2="11"/><line x1="14" x2="14" y1="18" y2="11"/><line x1="18" x2="18" y1="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
  dev: '<rect width="16" height="20" x="4" y="2" rx="2"/><line x1="12" x2="12.01" y1="18" y2="18"/>',
  set: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  box: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  pr: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/>',
};

export const icon = (n, size = 18, color = 'currentColor') =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:none">${I[n]}</svg>`;

export const pill = (tone, text) => `<span class="pill ${tone}">${text}</span>`;
export const btn = (text, kind = '', ic = '') =>
  `<span class="btn ${kind}">${ic ? icon(ic, 16) : ''}${text}</span>`;
export const tile = (label, value, sub, extra = '') =>
  `<div class="card tile"><div class="l">${label}</div><div class="v num">${value}</div><div class="sub">${sub}</div>${extra}</div>`;
export const tabs = (items, on) =>
  `<div class="tabs">${items.map((t) => `<span class="${t === on ? 'on' : ''}">${t}</span>`).join('')}</div>`;
export const filter = (items, on) =>
  `<div class="filter">${items.map((t) => `<span class="${t === on ? 'on' : ''}">${t}</span>`).join('')}</div>`;

/** headers: [text, align?]; rows: arrays of cell html. */
export const table = (headers, rows) =>
  `<table><thead><tr>${headers.map((h) => `<th class="${h[1] ?? ''}">${h[0]}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => `<td class="${headers[i][1] ?? ''} ${headers[i][1] === 'r' ? 'num' : ''}">${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
export const cell2 = (a, b) => `<div class="semi">${a}</div><div class="sub">${b}</div>`;

const NAV = [
  ['Operations', 'ops'],
  ['Menus', 'menus'],
  ['Inventory', 'inv'],
  ['Purchasing', 'buy'],
  ['Reports', 'rep'],
  ['CRM', 'crm'],
  ['HR', 'hr'],
  ['Finance', 'fin'],
  ['Devices', 'dev'],
  ['Settings', 'set'],
];

/** The HQ page of the launch screens: sidebar with the Relay card, top bar, then `body`. */
export function hq({ active, crumb, title, actions = '', body, w = 1440, h = 900, pageTitle }) {
  const nav = NAV.map(
    ([name, ic]) =>
      `<a href="#" class="${name === active ? 'on' : ''}">${icon(ic, 18, name === active ? 'var(--primary)' : 'var(--text-muted)')}${name}</a>`,
  ).join('');
  const board = `<div class="board" style="width:${w}px;height:${h}px">
<nav class="nav">
<div class="row" style="padding:4px 8px 16px;gap:10px"><span style="width:28px;height:28px;border-radius:8px;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">T</span><span style="font-size:18px;font-weight:700">Tably</span><span class="small semi muted">HQ</span></div>
<div class="row" style="padding:8px;border-radius:8px;border:1px solid var(--border);margin-bottom:12px"><span style="width:32px;height:32px;border-radius:6px;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600">NK</span><div class="grow"><div class="small muted">Nonna's Kitchen</div><div class="semi">Camden High St</div></div>${icon('down', 16, 'var(--text-muted)')}</div>
${nav}
<div style="flex:1"></div>
<div style="padding:12px;border-radius:12px;background:var(--muted)"><div class="row" style="justify-content:space-between"><span class="row semi" style="gap:8px">${icon('dev', 18)}Relay</span>${pill('success', 'Synced')}</div><div class="small muted" style="margin-top:8px">4 tablets · 2 printers · last sync 12s ago</div></div>
</nav>
<div class="main">
<div class="top"><div class="grow"><div class="crumb">${crumb}</div><div class="title">${title}</div></div>
<div class="search">${icon('search', 16)}Search items, suppliers, orders</div>
<span class="chip">${icon('cloud', 16)}All locations synced</span>
<span class="iconbtn">${icon('bell', 18)}</span><span class="avatar">AM</span></div>
<div class="content">${actions ? `<div class="row" style="justify-content:flex-end;margin-bottom:-4px">${actions}</div>` : ''}${body}</div>
</div></div>`;
  return page(pageTitle ?? title, board);
}

/** A tablet-browser page (HQ opened on a tablet: no sidebar, big touch targets), 1194×834 like the terminal boards. */
export function tablet({ title, crumb, body, who = 'Marco R.', w = 1194, h = 834 }) {
  const board = `<div class="board" style="width:${w}px;height:${h}px;flex-direction:column">
<div class="top" style="height:72px;padding:0 24px"><span style="width:32px;height:32px;border-radius:8px;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">T</span><div class="grow"><div class="crumb">${crumb}</div><div class="title">${title}</div></div><span class="chip" style="height:40px">${icon('cloud', 16)}Online</span><span class="row" style="height:48px;padding:0 16px 0 6px;border:1px solid var(--border);border-radius:999px;gap:8px"><span class="avatar" style="width:36px;height:36px">${who.slice(0, 1)}${who.split(' ')[1]?.[0] ?? ''}</span><span class="semi">${who}</span></span></div>
<div class="content" style="padding:20px 24px">${body}</div></div>`;
  return page(title, board);
}

export const page = (title, board) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
${board}
</body>
</html>
`;
