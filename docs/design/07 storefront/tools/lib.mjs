// Subscription and storefront boards: the HQ shell, tiles, pills, tables, dialog and form pieces of the finance boards,
// plus a guest-site shell for the public storefront. Same tokens (../../03 launch screens/tokens.json).
export * from '../../05 finance/tools/lib.mjs';
import { page } from '../../05 finance/tools/lib.mjs';

/** The guest's storefront: no HQ chrome, the restaurant's name on top, Tably's tokens. */
export function store({ body, w = 1280, h = 860, title = "Nonna's Kitchen · Order online" }) {
  const board = `<div class="board" style="width:${w}px;height:${h}px;flex-direction:column;background:var(--background)">
<div class="row" style="height:72px;padding:0 32px;background:var(--surface);border-bottom:1px solid var(--border);gap:14px;flex:none">
<span style="width:36px;height:36px;border-radius:8px;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">NK</span>
<div class="grow"><div style="font-size:18px;font-weight:600">Nonna's Kitchen</div><div class="small muted">Camden High St · Pickup</div></div>
<span class="small muted">Open today 11:30 – 22:00</span></div>
<div style="flex:1;overflow:hidden;padding:24px 32px">${body}</div></div>`;
  return page(title, board);
}

/** A phone-sized guest page. */
export function phone({ body, title = 'Your order · Nonna\'s Kitchen' }) {
  const board = `<div class="board" style="width:390px;height:844px;flex-direction:column;background:var(--background)">
<div class="row" style="height:60px;padding:0 16px;background:var(--surface);border-bottom:1px solid var(--border);gap:10px;flex:none">
<span style="width:30px;height:30px;border-radius:8px;background:var(--primary);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px">NK</span>
<div class="semi">Nonna's Kitchen</div></div>
<div style="flex:1;padding:16px;display:flex;flex-direction:column;gap:12px">${body}</div></div>`;
  return page(title, board);
}
