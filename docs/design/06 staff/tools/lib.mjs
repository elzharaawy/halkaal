// Staff and payroll boards: the HQ shell, tiles, pills, tables, dialog and form pieces of the finance boards, plus a
// few icons they lack. Same tokens (../../03 launch screens/tokens.json).
export * from '../../05 finance/tools/lib.mjs';

const EXTRA = {
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  cal: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
  coffee:
    '<path d="M10 2v2"/><path d="M14 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
};

/** An icon that only these boards use. */
export const ico = (n, size = 18, color = 'currentColor') =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:none">${EXTRA[n]}</svg>`;

/** Initials in a circle, for staff rows. */
export const who = (name, tone = 'var(--primary)') =>
  `<span class="row" style="gap:10px"><span style="width:28px;height:28px;border-radius:50%;background:${tone};color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600">${name
    .split(' ')
    .map((p) => p[0])
    .join('')}</span>${name}</span>`;

/** A block on the rota grid: job role colour, time, cost hidden. */
export const block = (time, role, tone = 'info', extra = '') =>
  `<div style="padding:6px 8px;border-radius:8px;background:var(--${tone}-soft);border-left:3px solid var(--${tone});font-size:12px;line-height:1.3;${extra}"><div class="semi num">${time}</div><div class="muted">${role}</div></div>`;
