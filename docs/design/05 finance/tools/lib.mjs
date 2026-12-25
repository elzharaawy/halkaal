// Finance and reports boards: the HQ shell, tiles, pills and tables of the inventory boards, plus a dialog and two
// small charts. Same tokens (../../03 launch screens/tokens.json).
export * from '../../04 inventory/tools/lib.mjs';
import { icon } from '../../04 inventory/tools/lib.mjs';

/** A dialog over the page (the scrim covers the whole board). */
export const modal = ({ title, sub = '', body, footer, w = 520 }) =>
  `<div style="position:absolute;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:5">
<div class="card" style="width:${w}px;box-shadow:0 20px 50px rgba(15,23,42,.25)">
<div class="pad" style="padding:20px 24px 8px"><div class="row" style="justify-content:space-between"><span style="font-size:18px;font-weight:600">${title}</span><span class="muted">✕</span></div>${sub ? `<div class="muted" style="margin-top:4px">${sub}</div>` : ''}</div>
<div style="padding:12px 24px;display:flex;flex-direction:column;gap:14px">${body}</div>
<div class="row" style="justify-content:flex-end;padding:12px 24px 20px">${footer}</div>
</div></div>`;

/** label + control */
export const field = (label, control, hint = '') =>
  `<div><div class="label">${label}</div>${control}${hint ? `<div class="sub" style="margin-top:6px">${hint}</div>` : ''}</div>`;
export const input = (text, extra = '') => `<div class="input" style="${extra}">${text}</div>`;
export const select = (text) =>
  `<div class="input" style="justify-content:space-between"><span>${text}</span>${icon('down', 16, 'var(--text-muted)')}</div>`;

/** A line chart: `a` (this period, solid) and `b` (previous, dotted), values in the same unit. */
export function lineChart({ a, b, w = 1060, h = 200, labels = [], max }) {
  const top = max ?? Math.max(...a, ...(b ?? [])) * 1.1;
  const x = (i, n) => 48 + (i * (w - 64)) / (n - 1);
  const y = (v) => 12 + (h - 40) * (1 - v / top);
  const path = (vs) => vs.map((v, i) => `${i ? 'L' : 'M'}${x(i, vs.length).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const v = top * f;
      return `<line x1="48" x2="${w - 16}" y1="${y(v)}" y2="${y(v)}" stroke="var(--border)"/><text x="40" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--text-muted)">$${v >= 1000 ? `${(v / 1000).toFixed(v % 1000 ? 1 : 0)}k` : Math.round(v)}</text>`;
    })
    .join('');
  const area = `${path(a)} L${x(a.length - 1, a.length)},${y(0)} L${x(0, a.length)},${y(0)} Z`;
  const xl = labels
    .map(([i, t]) => `<text x="${x(i, a.length)}" y="${h - 6}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${t}</text>`)
    .join('');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">${grid}<path d="${area}" fill="var(--primary-soft)" opacity=".6"/>${b ? `<path d="${path(b)}" fill="none" stroke="var(--text-muted)" stroke-width="1.5" stroke-dasharray="4 4"/>` : ''}<path d="${path(a)}" fill="none" stroke="var(--primary)" stroke-width="2"/>${xl}</svg>`;
}

/** Vertical bars with a label under each. */
export function bars({ values, labels, w = 340, h = 170, hi = -1 }) {
  const top = Math.max(...values) * 1.1;
  const bw = (w - 8) / values.length;
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">${values
    .map((v, i) => {
      const bh = ((h - 22) * v) / top;
      return `<rect x="${4 + i * bw + 2}" y="${h - 18 - bh}" width="${bw - 4}" height="${bh}" rx="3" fill="${i === hi ? 'var(--primary)' : 'var(--primary-soft)'}" stroke="var(--primary)" stroke-opacity="${i === hi ? 0 : 0.35}"/>${labels[i] ? `<text x="${4 + i * bw + bw / 2}" y="${h - 4}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${labels[i]}</text>` : ''}`;
    })
    .join('')}</svg>`;
}

/** Horizontal share bar with a label and value. */
export const share = (name, pct, value) =>
  `<div style="margin-bottom:12px"><div class="row small" style="justify-content:space-between"><span>${name}</span><span class="num muted">${value}</span></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;

export const red = (t) => `<span style="color:var(--danger)">${t}</span>`;
export const green = (t) => `<span style="color:var(--success)">${t}</span>`;
export const ok = (t) => `<span class="row" style="gap:8px">${icon('check', 16, 'var(--success)')}${t}</span>`;
export const warnRow = (t) => `<span class="row" style="gap:8px">${icon('warn', 16, 'var(--warning)')}${t}</span>`;
