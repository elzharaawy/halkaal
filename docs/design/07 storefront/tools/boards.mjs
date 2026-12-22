// The subscription and storefront boards (docs/phase-7-plan.md §10). One entry per PNG; render.mjs writes them.
import {
  btn,
  cell2,
  field,
  hq,
  icon,
  input,
  modal,
  ok,
  phone,
  pill,
  select,
  store,
  table,
  tablet,
  tabs,
  tile,
} from './lib.mjs';

export const boards = {};

const SETTINGS_TABS = ['Business', 'Locations', 'Plan & billing', 'Payments'];
const note = (tone, text, ic = tone === 'warning' || tone === 'danger' ? 'warn' : 'info') =>
  `<div class="note ${tone}">${icon(ic, 18, `var(--${tone})`)}<div>${text}</div></div>`;
const feature = (name, on) =>
  `<div class="row" style="gap:8px">${on ? icon('check', 16, 'var(--success)') : icon('lock', 16, 'var(--text-muted)')}<span class="${on ? '' : 'muted'}">${name}</span></div>`;

// ─── 1. Plan and billing (slices 1-2) ────────────────────────────────────────
boards['plan-billing'] = hq({
  active: 'Settings',
  crumb: 'Settings',
  title: 'Plan & billing',
  actions: `${btn('Manage payment card', '')}${btn('Change plan', 'p')}`,
  body: `
${tabs(SETTINGS_TABS, 'Plan & billing')}
${note('info', '<span class="semi">Pro trial: 18 days left</span> (ends Jan 9, 2027). No card is needed until then; add one to keep Pro after the trial.')}
<div class="tiles" style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px">
${tile('Plan', 'Pro', 'Trial until Jan 9')}
${tile('Locations', '2 of 5', 'Pro allows 5')}
${tile('Next charge', '$298.00', '2 locations × $149.00 · Jan 9')}
${tile('Status', pill('info', 'Trialing'), 'Test mode: no real card is charged')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 420px;gap:16px;align-items:start">
<div class="card" style="overflow:hidden"><div class="pad h2" style="border-bottom:1px solid var(--border)">Invoices</div>${table(
    [['Date'], ['Period'], ['Amount', 'r'], ['Status'], ['']],
    [
      ['Dec 9, 2026', 'Dec 9 – Jan 8', '$0.00', pill('neutral', 'Trial'), 'PDF'],
    ],
  )}<div class="pad sub">Invoices come from the payment processor. Enter them as a bill for an expense-only supplier if you want them in your books.</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px">
<div class="h2">What Pro includes</div>
${feature('POS, kitchen display, menu, reports, finance', true)}
${feature('Relay (offline at the venue)', true)}
${feature('Inventory and purchasing', true)}
${feature('Staff, rota, timesheets and payroll', true)}
${feature('Online storefront (pickup)', true)}
<div class="sep"></div>
<div class="small muted">Core: POS, kitchen display, menu, reports and finance, up to 2 locations.</div>
</div>
</div>
<div class="sub">Only the owner can change the plan or the card. Card details are typed on the payment processor's page, never in Tably.</div>`,
});

// ─── 2. Past due: HQ read-only (slice 2) ─────────────────────────────────────
boards['billing-read-only'] = hq({
  active: 'Menus',
  crumb: 'Menus',
  title: 'Menu items',
  actions: `${btn('Add item', 'p', 'plus')}`,
  body: `
<div class="note danger" style="align-items:center">${icon('lock', 18, 'var(--danger)')}<div class="grow"><span class="semi">HQ is read-only: the subscription has been past due since Dec 1.</span> The POS, kitchen display, Relay and clocking in and out keep working. You can still pay the bill and export your data.</div>${btn('Pay the bill', 'p')}${btn('Export data', '')}</div>
<div class="card" style="overflow:hidden;opacity:.75">${table(
    [['Item'], ['Category'], ['Price', 'r'], ['Online'], ['']],
    [
      ['Margherita', 'Pizza', '$15.00', pill('success', 'Shown'), '<span class="muted">Edit</span>'],
      ['Carbonara', 'Pasta', '$18.50', pill('success', 'Shown'), '<span class="muted">Edit</span>'],
      ['Tiramisu', 'Desserts', '$9.00', pill('neutral', 'Hidden'), '<span class="muted">Edit</span>'],
    ],
  )}</div>
<div class="sub">Changes are refused with "HQ is read-only until the subscription is paid" (409). Nothing is deleted; paying the bill unlocks everything at once.</div>`,
});

// ─── 3. Storefront settings (slice 3) ────────────────────────────────────────
boards['storefront-settings'] = hq({
  active: 'Settings',
  crumb: 'Settings · Locations',
  title: 'Storefront: Camden High St',
  actions: `${btn('Preview', '', 'eye')}${btn('Publish', 'p')}`,
  body: `
${tabs(['Details', 'Labour rules', 'Storefront', 'Tables', 'Devices'], 'Storefront')}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start">
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="h2">Page</div>
${field('Web address', input('<span class="muted">https://</span>nonnas-kitchen<span class="muted">.order.example</span>'), 'One address per business; each location has its own page on it.')}
${field('Name shown', input("Nonna's Kitchen · Camden High St"))}
${field('About', input('Fresh pasta, made every morning.', 'height:72px;align-items:flex-start'))}
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('Pickup ready in', select('20 minutes'))}${field('Orders per 15 minutes', input('10'))}</div>
${field('Tips', select('Off'), 'When on, guests see No tip / 15 / 18 / 20% / Custom, like the terminal.')}
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px">
<div class="h2">Opening hours for pickup</div>
${table(
  [['Day'], ['From'], ['To']],
  [
    ['Monday – Thursday', '11:30', '21:30'],
    ['Friday – Saturday', '11:30', '22:30'],
    ['Sunday', '12:00', '21:00'],
  ],
)}
${btn('Add a closed day', '', 'plus')}
${note('info', 'Items 86\'d on the kitchen display and items marked "not online" are hidden from the page at once.')}
</div>
</div>`,
});

// ─── 4. Online orders (slice 6) ──────────────────────────────────────────────
boards['online-orders'] = hq({
  active: 'Operations',
  crumb: 'Operations',
  title: 'Online orders',
  actions: `${btn('Pause online orders', '')}`,
  body: `
<div class="tiles" style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px">
${tile('Today', '23 orders', '$612.40 net sales')}
${tile('In the kitchen', '3', 'Next pickup 18:45')}
${tile('Awaiting payment', '1', 'Expires in 12 min')}
${tile('Refunded', '$18.50', '1 order')}
</div>
<div class="card" style="overflow:hidden">${table(
    [['Order'], ['Guest'], ['Pickup'], ['Items'], ['Total', 'r'], ['Status'], ['']],
    [
      ['#W-1042', 'Lucia', '18:45', 'Margherita, Tiramisu', '$26.13', pill('info', 'In the kitchen'), '›'],
      ['#W-1041', 'Tom', '18:30', 'Carbonara ×2', '$40.28', pill('success', 'Ready'), '›'],
      ['#W-1040', 'Ade', '18:15', 'Lasagne', '$19.04', pill('neutral', 'Collected'), '›'],
      ['#W-1039', 'Mei', '—', 'Margherita', '$16.33', pill('warning', 'Awaiting payment'), '›'],
      ['#W-1038', 'Sara', '17:50', 'Carbonara', '$20.14', pill('danger', 'Refunded'), '›'],
    ],
  )}</div>
<div class="sub">An order reaches the kitchen only once it is paid. Guest names and contact details are blanked 90 days after pickup; the amounts stay in the books.</div>`,
});

// ─── 5. Payments account (slice 5) ───────────────────────────────────────────
boards['payments-account'] = hq({
  active: 'Settings',
  crumb: 'Settings',
  title: 'Online payments',
  body: `
${tabs(SETTINGS_TABS, 'Payments')}
<div style="display:grid;grid-template-columns:minmax(0,1fr) 420px;gap:16px;align-items:start">
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="row" style="justify-content:space-between"><span class="h2">Payment processor account</span>${pill('success', 'Charges and payouts enabled')}</div>
<div class="kv"><span class="muted">Account</span><span class="num">acct_••••7Q2</span></div>
<div class="kv"><span class="muted">Mode</span>${pill('warning', 'Test mode')}</div>
<div class="kv"><span class="muted">Payouts to</span><span>The bank account set at the processor</span></div>
${ok('Guests can pay online at Camden High St')}
<div class="row" style="gap:8px">${btn('Open the processor dashboard', '')}${btn('Disconnect', '')}</div>
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:10px">
<div class="h2">How the money moves</div>
<div class="small">Guests pay into <span class="semi">your</span> processor account; you are the seller. Online sales post to <span class="semi">1030 Online payments clearing</span>; each payout moves the money to 1100 Bank, with the processor's fees in 6400.</div>
<div class="small muted">Tably never sees card numbers and takes no fee per order.</div>
</div>
</div>`,
});

// ─── 6. The guest's menu (slices 3-4) ────────────────────────────────────────
const item = (name, desc, price) =>
  `<div class="card pad row" style="gap:16px;align-items:flex-start"><div class="grow"><div class="semi">${name}</div><div class="small muted" style="margin-top:4px">${desc}</div><div class="semi num" style="margin-top:10px">${price}</div></div><span style="width:88px;height:88px;border-radius:10px;background:var(--muted)"></span></div>`;
boards['store-menu'] = store({
  body: `
<div style="display:grid;grid-template-columns:200px minmax(0,1fr) 340px;gap:24px;height:100%">
<div style="display:flex;flex-direction:column;gap:4px">${['Pizza', 'Pasta', 'Salads', 'Desserts', 'Drinks']
    .map((c, i) => `<div style="padding:10px 12px;border-radius:8px;${i === 0 ? 'background:var(--primary-soft);color:var(--primary);font-weight:600' : ''}">${c}</div>`)
    .join('')}</div>
<div style="display:flex;flex-direction:column;gap:12px">
<div style="font-size:22px;font-weight:600">Pizza</div>
${item('Margherita', 'Tomato, fior di latte, basil', '$15.00')}
${item('Diavola', 'Tomato, mozzarella, spicy salami', '$17.50')}
${item('Funghi', 'Mushrooms, mozzarella, thyme', '$16.50')}
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:12px;align-self:start">
<div class="h2">Your order</div>
<div class="kv"><span>1 × Margherita</span><span class="num">$15.00</span></div>
<div class="kv"><span>1 × Tiramisu</span><span class="num">$9.00</span></div>
<div class="sep"></div>
<div class="kv"><span class="muted">Subtotal</span><span class="num">$24.00</span></div>
<div class="kv"><span class="muted">Tax</span><span class="num">$2.13</span></div>
<div class="kv semi"><span>Total</span><span class="num">$26.13</span></div>
${field('Pickup', select('Today, 18:45'))}
${btn('Checkout', 'p')}
<div class="small muted">Prices are before tax; tax is added at checkout.</div>
</div>
</div>`,
});

// ─── 7. Checkout (slice 6) ───────────────────────────────────────────────────
boards['store-checkout'] = store({
  body: `
<div style="display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:24px;max-width:1000px;margin:0 auto">
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div style="font-size:22px;font-weight:600">Checkout</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${field('First name', input('Lucia'))}${field('Phone or e-mail', input('lucia@example.com'))}</div>
${field('Pickup', select('Today, 18:45'))}
${field('Note for the kitchen', input('<span class="muted">Optional</span>'))}
<div class="label">Card</div>
<div style="border:1px dashed var(--border);border-radius:10px;padding:16px;background:var(--muted)"><div class="small semi">The payment processor's card fields</div><div class="small muted" style="margin-top:4px">Typed into the processor's secure frame: Tably never sees the card number.</div></div>
${btn('Pay $26.13', 'p')}
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:10px;align-self:start">
<div class="h2">Order</div>
<div class="kv"><span>1 × Margherita</span><span class="num">$15.00</span></div>
<div class="kv"><span>1 × Tiramisu</span><span class="num">$9.00</span></div>
<div class="sep"></div>
<div class="kv"><span class="muted">Tax</span><span class="num">$2.13</span></div>
<div class="kv semi"><span>Total</span><span class="num">$26.13</span></div>
<div class="small muted">Priced by the restaurant's system when you pay; the kitchen gets your order once the payment goes through.</div>
</div>
</div>`,
});

// ─── 8. Order status (slice 6) ───────────────────────────────────────────────
boards['store-status'] = phone({
  body: `
<div class="card pad" style="display:flex;flex-direction:column;gap:12px;align-items:center;text-align:center">
${icon('check', 36, 'var(--success)')}
<div style="font-size:20px;font-weight:600">Thanks, Lucia</div>
<div class="muted">Order #W-1042 is in the kitchen.</div>
<div style="font-size:28px;font-weight:700" class="num">18:45</div>
<div class="small muted">Pickup at Camden High St, 12 Camden High St</div>
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:10px">
${cell2('Paid', '$26.13 by card')}
${cell2('In the kitchen', 'Since 18:27')}
<div class="muted">Ready · Collected</div>
</div>
<div class="small muted" style="text-align:center">This page updates by itself. We'll e-mail you when it's ready.</div>`,
});

// ─── 9. Kitchen display: an online ticket and the pause switch (slice 6) ────
boards['kds-online'] = tablet({
  title: 'Kitchen',
  crumb: 'Camden High St',
  who: 'Kitchen display',
  body: `
<div class="row" style="justify-content:space-between;margin-bottom:16px">${pill('info', 'Online orders on')}${btn('Pause online orders · 15 / 30 / 60 min', '')}</div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px">
<div class="card pad" style="display:flex;flex-direction:column;gap:8px;border-top:4px solid var(--primary)"><div class="row" style="justify-content:space-between"><span class="semi">#W-1042 · Lucia</span>${pill('primary', 'Online · pickup 18:45')}</div><div>1 × Margherita</div><div>1 × Tiramisu</div><div class="small muted">Paid · 4 min</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:8px;border-top:4px solid var(--info)"><div class="row" style="justify-content:space-between"><span class="semi">Table 7</span>${pill('info', 'Dine in')}</div><div>2 × Carbonara</div><div class="small muted">2 min</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:8px;border-top:4px solid var(--warning)"><div class="row" style="justify-content:space-between"><span class="semi">#W-1041 · Tom</span>${pill('primary', 'Online · pickup 18:30')}</div><div>2 × Carbonara</div><div class="small muted">Paid · 11 min</div></div>
</div>`,
});

// ─── 10. Change plan dialog (slice 2) ────────────────────────────────────────
boards['change-plan'] = hq({
  active: 'Settings',
  crumb: 'Settings',
  title: 'Plan & billing',
  body: `${tabs(SETTINGS_TABS, 'Plan & billing')}
${modal({
  title: 'Change plan',
  sub: 'Prices are per location per month. Card details are taken on the payment processor\'s page.',
  body: `
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
<div class="card pad" style="display:flex;flex-direction:column;gap:6px"><div class="semi">Core</div><div class="num" style="font-size:22px;font-weight:700">$79.00</div><div class="small muted">POS, kitchen display, menu, reports, finance · up to 2 locations</div></div>
<div class="card pad" style="display:flex;flex-direction:column;gap:6px;border:2px solid var(--primary)"><div class="semi">Pro</div><div class="num" style="font-size:22px;font-weight:700">$149.00</div><div class="small muted">Adds the Relay, inventory, payroll and the storefront · up to 5 locations</div></div>
</div>
<div class="small muted">Prices shown are examples: real prices are set by Tably before billing goes live.</div>`,
  footer: `${btn('Cancel', '')}${btn('Continue to payment', 'p')}`,
})}`,
});
