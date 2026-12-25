import { hq, tablet, icon, pill, btn, tile, tabs, filter, table, cell2 } from './lib.mjs';

const itemCell = (name, sub) => cell2(name, sub);
const INV_TABS = ['Stock items', 'Counts', 'Waste', 'Needs attention'];
const PUR_TABS = ['Purchase orders', 'Suppliers', 'Bills'];

export const boards = {};

// ─── 1. Stock items ─────────────────────────────────────────────────────────
boards['inventory-items'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Stock items',
  actions: `${btn('Log waste', '', 'trash')}${btn('Start a count', '', 'check')}${btn('New stock item', 'p', 'plus')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Stock value', '$18,420.55', '142 items at Camden High St')}
${tile('Below par', '9', 'Reorder soon · <a href="#">Make a purchase order</a>')}
${tile('Negative stock', '2', 'Sold more than the system thinks was in stock')}
${tile('Last count', '9 Dec', 'Ana C. · difference −$42.10')}
</div>
${tabs(INV_TABS, 'Stock items')}
<div class="row" style="justify-content:space-between">${filter(['All 142', 'Food 96', 'Beverage 38', 'Packaging 8', 'Below par 9'], 'All 142')}<div class="row"><div class="search" style="width:240px">${icon('search', 16)}Search stock items</div></div></div>
<div class="card" style="overflow:hidden">
${table(
  [['Stock item'], ['Category'], ['On hand', 'r'], ['Average cost', 'r'], ['Value', 'r'], ['Par', 'r'], ['Status']],
  [
    [itemCell('Mozzarella fior di latte', 'Greco Foods · bag 1 kg'), 'Food', '14.2 kg', '$9.62 / kg', '$136.60', '10 kg', pill('success', 'In stock')],
    [itemCell('San Marzano tomatoes', 'Greco Foods · tin 2.5 kg'), 'Food', '55.0 kg', '$1.66 / kg', '$91.30', '40 kg', pill('success', 'In stock')],
    [itemCell('00 flour', 'Molino Rossi · sack 25 kg'), 'Food', '38.5 kg', '$0.92 / kg', '$35.42', '50 kg', pill('warning', 'Below par')],
    [itemCell('Guanciale', 'Salumeria Bruni · piece ~1.5 kg'), 'Food', '1.8 kg', '$18.40 / kg', '$33.12', '3 kg', pill('warning', 'Below par')],
    [itemCell('Espresso beans', 'Caffè Nero Roasters · bag 1 kg'), 'Beverage', '6.5 kg', '$19.00 / kg', '$123.50', '5 kg', pill('success', 'In stock')],
    [itemCell('Oat milk', 'Metro Beverage · case 12 × 1 L'), 'Beverage', '−2.0 L', '$2.10 / L', '−$4.20', '6 L', pill('danger', 'Negative')],
    [itemCell('Takeaway box 12 in', 'Pack &amp; Co · case 200'), 'Packaging', '240 each', '$0.31', '$74.40', '200 each', pill('success', 'In stock')],
    [itemCell('Paper bag, large', 'Pack &amp; Co · case 500'), 'Packaging', '85 each', '$0.12', '$10.20', '100 each', pill('warning', 'Below par')],
  ],
)}
</div>
<div class="small muted">Quantities are kept in grams, millilitres and each, and shown in kg and L. Value is weighted average cost. Cleaning supplies are not stock: they are entered as expenses on a supplier bill.</div>`,
});

// ─── 2. Stock item detail ───────────────────────────────────────────────────
boards['inventory-item-detail'] = hq({
  active: 'Inventory',
  crumb: 'Inventory · Stock items',
  title: 'Mozzarella fior di latte',
  actions: `${btn('Log waste', '', 'trash')}${btn('Edit item', '')}${btn('Order more', 'p', 'buy')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('On hand', '14.2 kg', 'Par 10 kg · Camden High St')}
${tile('Stock value', '$136.60', 'Food · account 1200')}
${tile('Average cost', '$9.62 / kg', 'Weighted: each receipt moves it')}
${tile('Last paid', '$9.80 / kg', 'Greco Foods · PO-0041 · 18 Dec')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px;min-height:0;flex:1">
<div class="card" style="overflow:hidden;display:flex;flex-direction:column">
<div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">Movements</span>${filter(['All', 'Receipts', 'Sales', 'Waste', 'Counts'], 'All')}</div>
${table(
  [['When'], ['What'], ['Quantity', 'r'], ['Value', 'r'], ['Source']],
  [
    ['Today 19:42', pill('info', 'Sale'), '−0.50 kg', '−$4.81', 'Order #318 paid'],
    ['Today 19:31', pill('info', 'Sale'), '−0.25 kg', '−$2.41', 'Order #316 paid'],
    ['Today 12:05', pill('warning', 'Waste'), '−0.40 kg', '−$3.85', 'Spoiled · Marco R.'],
    ['Yesterday 08:20', pill('success', 'Receipt'), '+8.00 kg', '+$78.40', 'PO-0041 · Greco Foods · Ana C.'],
    ['9 Dec 22:10', pill('muted', 'Count'), '−0.25 kg', '−$2.41', 'Count of 9 Dec · Ana C.'],
    ['9 Dec 21:55', pill('info', 'Sale'), '−0.75 kg', '−$7.22', 'Order #290 paid'],
  ],
)}
</div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad"><div class="h2" style="margin-bottom:10px">Units</div>
<div class="kv"><span class="muted">Kept and used in recipes as</span><span class="semi">grams</span><span class="muted">Shown as</span><span class="semi">kg</span><span class="muted">Bag</span><span class="num">1 kg = 1,000 g</span><span class="muted">Case</span><span class="num">4 × 1 kg = 4,000 g</span></div></div>
<div class="card pad"><div class="h2" style="margin-bottom:10px">Suppliers</div>
<div class="row" style="justify-content:space-between;padding:6px 0"><div><div class="semi">Greco Foods ${pill('info', 'Default')}</div><div class="sub">Bag 1 kg · sku MZ-1000</div></div><span class="num semi">$9.80</span></div>
<div class="sep"></div>
<div class="row" style="justify-content:space-between;padding:6px 0"><div><div class="semi">Metro Dairy</div><div class="sub">Case 4 × 1 kg · sku FDL-4</div></div><span class="num semi">$10.20</span></div></div>
<div class="card pad"><div class="h2" style="margin-bottom:10px">Used in recipes</div>
<div class="row" style="justify-content:space-between;padding:4px 0"><span>Margherita pizza</span><span class="num muted">125 g</span></div>
<div class="row" style="justify-content:space-between;padding:4px 0"><span>Quattro formaggi</span><span class="num muted">90 g</span></div>
<div class="row" style="justify-content:space-between;padding:4px 0"><span>Caprese</span><span class="num muted">100 g</span></div></div>
</div></div>`,
});

// ─── 3. Suppliers ───────────────────────────────────────────────────────────
const spark = `<svg width="100%" height="80" viewBox="0 0 320 80" preserveAspectRatio="none" aria-hidden="true"><polyline fill="none" stroke="var(--primary)" stroke-width="2" points="0,60 40,58 80,52 120,50 160,44 200,46 240,34 280,30 320,22"/><polyline fill="var(--primary-soft)" opacity=".5" stroke="none" points="0,60 40,58 80,52 120,50 160,44 200,46 240,34 280,30 320,22 320,80 0,80"/></svg>`;
boards['suppliers'] = hq({
  active: 'Purchasing',
  crumb: 'Purchasing',
  title: 'Suppliers',
  actions: `${btn('New supplier', 'p', 'plus')}`,
  body: `
${tabs(PUR_TABS, 'Suppliers')}
<div style="display:grid;grid-template-columns:minmax(0,1fr) 440px;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden">
${table(
  [['Supplier'], ['Items', 'r'], ['Terms'], ['Open orders', 'r'], ['We owe', 'r'], ['Last order']],
  [
    [`<div class="semi">Greco Foods</div><div class="sub">orders@grecofoods.example</div>`, '48', 'Net 14', '1', '$412.80', '18 Dec'],
    [`<div class="semi">Metro Dairy</div><div class="sub">Sam, 555-0142</div>`, '14', 'Net 7', '1', '$226.40', '16 Dec'],
    [`<div class="semi">Molino Rossi</div><div class="sub">Flour and dry goods</div>`, '9', 'Net 30', '0', '$1,180.00', '2 Dec'],
    [`<div class="semi">Salumeria Bruni</div><div class="sub">Cured meats</div>`, '7', 'Net 14', '1', '$0.00', '15 Dec'],
    [`<div class="semi">Metro Beverage</div><div class="sub">Drinks, 3 reps</div>`, '31', 'Net 14', '1', '$1,431.55', '17 Dec'],
    [`<div class="semi">Pack &amp; Co</div><div class="sub">Takeaway packaging</div>`, '8', 'Net 30', '0', '$655.40', '28 Nov'],
    [`<div class="semi">City Cleaning Supply</div><div class="sub">Expense only · not stock</div>`, '—', 'Net 30', '0', '$0.00', '1 Dec'],
  ],
)}
</div>
<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
<div class="row" style="justify-content:space-between"><div><div class="h2">Greco Foods</div><div class="sub">Net 14 days · 48 items</div></div>${btn('Edit')}</div>
<div class="tiles" style="grid-template-columns:1fr 1fr;gap:12px"><div class="card pad" style="border-radius:10px"><div class="sub">We owe</div><div class="semi num" style="font-size:20px">$412.80</div></div><div class="card pad" style="border-radius:10px"><div class="sub">Spent, 90 days</div><div class="semi num" style="font-size:20px">$6,904.10</div></div></div>
<div><div class="semi" style="margin-bottom:6px">Mozzarella fior di latte · price per kg</div>${spark}<div class="row small muted" style="justify-content:space-between"><span>Sep</span><span>Oct</span><span>Nov</span><span>Dec · $9.80 <span style="color:var(--warning)">+9.8%</span></span></div></div>
<div class="sep"></div>
<div class="semi">Items they sell</div>
${table(
  [['Item'], ['Unit'], ['Price', 'r']],
  [
    ['Mozzarella fior di latte', 'Bag 1 kg', '$9.80'],
    ['San Marzano tomatoes', 'Tin 2.5 kg', '$4.15'],
    ['Extra virgin olive oil', 'Can 5 L', '$59.00'],
    ['Parmigiano Reggiano', 'Wedge ~1 kg', '$24.50'],
  ],
)}
</div></div>`,
});

// ─── 4. Purchase orders ─────────────────────────────────────────────────────
boards['purchase-orders'] = hq({
  active: 'Purchasing',
  crumb: 'Purchasing',
  title: 'Purchase orders',
  actions: `${btn('New purchase order', 'p', 'plus')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Open orders', '5', '$2,184.60 on order')}
${tile('Arriving this week', '3', 'Next: Greco Foods, Thu 22 Dec')}
${tile('Part received', '1', 'Metro Beverage · 2 lines still to come')}
${tile('We owe suppliers', '$3,906.15', '2 bills due in 7 days')}
</div>
${tabs(PUR_TABS, 'Purchase orders')}
<div class="row" style="justify-content:space-between">${filter(['All 18', 'Draft 1', 'Sent 3', 'Part received 1', 'Received 12', 'Cancelled 1'], 'All 18')}<div class="search" style="width:240px">${icon('search', 16)}Search orders</div></div>
<div class="card" style="overflow:hidden">
${table(
  [['Order'], ['Supplier'], ['Status'], ['Expected'], ['Lines', 'r'], ['Total', 'r'], ['By']],
  [
    [cell2('PO-0043', 'Camden High St'), 'Salumeria Bruni', pill('muted', 'Draft'), '—', '3', '$186.30', 'Ana C.'],
    [cell2('PO-0042', 'Camden High St'), 'Greco Foods', pill('info', 'Sent'), 'Thu 22 Dec', '6', '$412.80', 'Ana C.'],
    [cell2('PO-0041', 'Camden High St'), 'Metro Dairy', pill('info', 'Sent'), 'Wed 21 Dec', '4', '$226.40', 'Ana C.'],
    [cell2('PO-0040', 'Camden High St'), 'Metro Beverage', pill('warning', 'Part received'), 'Tue 20 Dec', '8', '$1,431.55', 'Marco R.'],
    [cell2('PO-0039', 'Camden High St'), 'Greco Foods', pill('success', 'Received'), '18 Dec', '5', '$398.60', 'Ana C.'],
    [cell2('PO-0038', 'Camden High St'), 'Pack &amp; Co', pill('success', 'Received'), '14 Dec', '2', '$655.40', 'Ana C.'],
    [cell2('PO-0037', 'Camden High St'), 'Molino Rossi', pill('success', 'Received'), '2 Dec', '3', '$1,180.00', 'Ana C.'],
    [cell2('PO-0036', 'Camden High St'), 'Greco Foods', pill('danger', 'Cancelled'), '—', '4', '$301.20', 'Ana C.'],
  ],
)}
</div>`,
});

// ─── 5. Purchase order detail ───────────────────────────────────────────────
boards['purchase-order-detail'] = hq({
  active: 'Purchasing',
  crumb: 'Purchasing · Purchase orders',
  title: 'PO-0042 · Greco Foods',
  actions: `${btn('Print', '', 'pr')}${btn('Copy order text', '')}${btn('Receive goods', 'p', 'box')}`,
  body: `
<div class="row" style="gap:16px">${pill('info', 'Sent')}<span class="muted">Sent 20 Dec by Ana C. · expected Thu 22 Dec · deliver to Camden High St · terms Net 14</span></div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden;align-self:start">
${table(
  [['Stock item'], ['Unit'], ['Quantity', 'r'], ['Unit price', 'r'], ['Line total', 'r'], ['Received', 'r']],
  [
    ['Mozzarella fior di latte', 'Bag 1 kg', '20', '$9.80', '$196.00', '0 of 20'],
    ['San Marzano tomatoes', 'Tin 2.5 kg', '24', '$4.15', '$99.60', '0 of 24'],
    ['Extra virgin olive oil', 'Can 5 L', '2', '$59.00', '$118.00', '0 of 2'],
    ['Parmigiano Reggiano', 'Wedge ~1 kg', '3', '$24.50', '$73.50', '0 of 3'],
    ['Fresh basil', 'Bunch 100 g', '10', '$2.20', '$22.00', '0 of 10'],
    ['San Pellegrino 750 ml', 'Case 12', '2', '$17.40', '$34.80', '0 of 2'],
  ],
)}
</div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad"><div class="h2" style="margin-bottom:12px">Totals</div>
<div class="kv"><span class="muted">Goods</span><span class="num">$398.60</span><span class="muted">Sales tax and delivery</span><span class="num">$14.20</span></div>
<div class="sep" style="margin:12px 0"></div>
<div class="row" style="justify-content:space-between"><span class="semi">We will owe</span><span class="num semi" style="font-size:20px">$412.80</span></div></div>
<div class="note info">${icon('info', 18, 'var(--info)')}<div><b>Tax is part of the cost.</b> Sales tax and fees paid on a delivery are spread over its lines, so each item's average cost includes them. There is no tax to reclaim.</div></div>
<div class="card pad"><div class="h2" style="margin-bottom:8px">Notes to supplier</div><div class="muted">Please deliver before 10:00, rear entrance.</div></div>
</div></div>`,
});

// ─── 6. Receive goods (tablet browser) ──────────────────────────────────────
const stepper = (v, warn) => `<div class="row" style="display:inline-flex;gap:0;border:1px solid ${warn ? 'var(--warning)' : 'var(--border)'};border-radius:10px;overflow:hidden;background:var(--surface)"><span style="width:56px;height:56px;display:flex;align-items:center;justify-content:center;font-size:24px;background:var(--muted)">−</span><span class="num semi" style="width:72px;text-align:center;font-size:20px">${v}</span><span style="width:56px;height:56px;display:flex;align-items:center;justify-content:center;font-size:24px;background:var(--muted)">+</span></div>`;
boards['receive-goods'] = tablet({
  crumb: 'Purchasing · PO-0042 · Greco Foods',
  title: 'Receive goods',
  body: `
<div class="row" style="gap:12px">${pill('info', 'Sent')}<span class="muted">Expected today · counted at the door by you. Anything you change here is what goes on the books.</span></div>
<div class="card" style="overflow:hidden">
${table(
  [['Stock item'], ['Ordered', 'r'], ['Received', 'r'], ['Price on delivery note', 'r']],
  [
    [cell2('Mozzarella fior di latte', 'Bag 1 kg'), '20', stepper(20), `<div class="row" style="justify-content:flex-end;gap:10px">${pill('warning', '+8.2%')}<span class="input" style="width:100px;justify-content:flex-end;border-color:var(--warning)">$10.60</span></div><div class="sub">Was $9.80</div>`],
    [cell2('San Marzano tomatoes', 'Tin 2.5 kg'), '24', stepper(24), `<span class="input" style="width:100px;margin-left:auto;justify-content:flex-end">$4.15</span>`],
    [cell2('Extra virgin olive oil', 'Can 5 L'), '2', stepper(1, true), `<span class="input" style="width:100px;margin-left:auto;justify-content:flex-end">$59.00</span><div class="sub" style="color:var(--warning)">1 short</div>`],
  ],
)}
</div>
<div style="display:grid;grid-template-columns:1fr 320px;gap:16px;align-items:start">
<div class="note warning">${icon('warn', 18, 'var(--warning)')}<div><b>2 things to check.</b> Mozzarella costs 8.2% more than the last delivery. One can of olive oil is short: the order stays open for it.</div></div>
<div class="card pad"><div class="kv"><span class="muted">Goods received</span><span class="num">$447.20</span><span class="muted">Sales tax and delivery</span><span class="num">$14.20</span></div><div class="sep" style="margin:10px 0"></div><div class="row" style="justify-content:space-between"><span class="semi">Payable to Greco Foods</span><span class="num semi" style="font-size:20px">$461.40</span></div></div>
</div>
<div style="flex:1"></div>
<div class="row" style="justify-content:space-between"><span class="small muted">${icon('lock', 14)} Needs the permission <b>inventory:receive</b>. Posts: Inventory +$461.40, Accounts payable +$461.40.</span><div class="row">${btn('Save for later', 'lg')}${btn('Receive goods', 'p lg')}</div></div>`,
});

// ─── 7. Recipe ──────────────────────────────────────────────────────────────
boards['recipe'] = hq({
  active: 'Menus',
  crumb: 'Menus · Pizza',
  title: 'Margherita pizza',
  actions: `${btn('History', '')}${btn('Save new version', 'p')}`,
  body: `
${tabs(['Details', 'Modifiers', 'Availability', 'Recipe'], 'Recipe')}
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Cost per portion', '$2.91', 'At current average costs')}
${tile('Menu price', '$14.00', 'Before sales tax')}
${tile('Food cost', '20.8%', 'Target 28% or less')}
${tile('Margin', '$11.09', 'Per portion')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden;align-self:start">
<div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">One portion uses</span><span class="sub">Valid from 1 Dec 2026 · for every location</span></div>
${table(
  [['Ingredient'], ['Quantity', 'r'], ['Waste', 'r'], ['Cost', 'r'], ['']],
  [
    [cell2('Pizza dough ball', 'Prepared · makes 20 balls per batch'), '1 each', '0%', '$0.58', icon('trash', 16, 'var(--text-muted)')],
    [cell2('San Marzano tomatoes', 'Stock item'), '80 g', '5%', '$0.14', icon('trash', 16, 'var(--text-muted)')],
    [cell2('Mozzarella fior di latte', 'Stock item'), '125 g', '3%', '$1.24', icon('trash', 16, 'var(--text-muted)')],
    [cell2('Fresh basil', 'Stock item'), '4 g', '10%', '$0.10', icon('trash', 16, 'var(--text-muted)')],
    [cell2('Extra virgin olive oil', 'Stock item'), '8 ml', '0%', '$0.09', icon('trash', 16, 'var(--text-muted)')],
    [cell2('Cooking and prep overhead', 'Not tracked: leave out'), '—', '—', '—', ''],
  ],
)}
<div class="pad row" style="border-top:1px solid var(--border)">${btn('Add ingredient', '', 'plus')}${btn('Add prepared item', '', 'plus')}</div>
</div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card pad"><div class="h2" style="margin-bottom:10px">Modifiers add to it</div>
<div class="row" style="justify-content:space-between;padding:6px 0"><div><div class="semi">Extra mozzarella</div><div class="sub">Modifier option</div></div><span class="num muted">+60 g · $0.59</span></div>
<div class="sep"></div>
<div class="row" style="justify-content:space-between;padding:6px 0"><div><div class="semi">Takeaway</div><div class="sub">Packaging</div></div><span class="num muted">Takeaway box 12 in × 1 · $0.31</span></div></div>
<div class="card pad"><div class="h2" style="margin-bottom:10px">Where the cost goes</div>
${[['Mozzarella', 43], ['Dough', 20], ['Tomatoes', 5], ['Oil and basil', 7]].map(([n, p]) => `<div style="margin-bottom:10px"><div class="row small" style="justify-content:space-between"><span>${n}</span><span class="num muted">${p}%</span></div><div class="bar"><i style="width:${p * 2}%"></i></div></div>`).join('')}</div>
<div class="note info">${icon('info', 18, 'var(--info)')}<div>A change is saved as a new version from the date you choose. Sales before that date keep the old recipe.</div></div>
</div></div>`,
});

// ─── 8. First count (opening stock) ─────────────────────────────────────────
boards['first-count'] = hq({
  active: 'Inventory',
  crumb: 'Inventory · Counts',
  title: 'First count: opening stock',
  actions: `${btn('Save draft', '')}${btn('Post opening stock', 'p', 'check')}`,
  body: `
<div class="note info">${icon('info', 18, 'var(--info)')}<div><b>Go-live count.</b> Count every item and give what it cost per unit. Posting it makes this the opening stock in the books (inventory up, owner's equity up). It can be done once per location; after that, use regular counts.</div></div>
<div class="row" style="gap:16px"><div class="grow"><div class="row small" style="justify-content:space-between;margin-bottom:6px"><span class="semi">86 of 142 items counted</span><span class="muted">Walk-in fridge, Dry store, Bar done · Freezer, Packaging to go</span></div><div class="bar"><i style="width:60%"></i></div></div></div>
${filter(['All 142', 'Not counted 56', 'Walk-in fridge 31', 'Dry store 44', 'Bar 25', 'Freezer 22', 'Packaging 8'], 'Not counted 56')}
<div class="card" style="overflow:hidden">
${table(
  [['Stock item'], ['Area'], ['Counted', 'r'], ['Cost per unit', 'r'], ['Value', 'r']],
  [
    [cell2('Guanciale', 'Salumeria Bruni'), 'Walk-in fridge', `<span class="input" style="width:110px;margin-left:auto;justify-content:flex-end">1.8 kg</span>`, `<span class="input" style="width:110px;margin-left:auto;justify-content:flex-end">$18.40</span>`, '$33.12'],
    [cell2('Ricotta', 'Metro Dairy'), 'Walk-in fridge', `<span class="input" style="width:110px;margin-left:auto;justify-content:flex-end">2.5 kg</span>`, `<span class="input" style="width:110px;margin-left:auto;justify-content:flex-end">$6.20</span>`, '$15.50'],
    [cell2('Frozen calamari', 'Greco Foods'), 'Freezer', `<span class="input" style="width:110px;margin-left:auto;justify-content:flex-end;border-color:var(--primary)">6.0 kg</span>`, `<span class="input" style="width:110px;margin-left:auto;justify-content:flex-end;border-color:var(--primary)">$</span>`, '—'],
    [cell2('Frozen prawns', 'Greco Foods'), 'Freezer', `<span class="input muted" style="width:110px;margin-left:auto;justify-content:flex-end">kg</span>`, `<span class="input muted" style="width:110px;margin-left:auto;justify-content:flex-end">$</span>`, '—'],
    [cell2('Takeaway box 12 in', 'Pack &amp; Co'), 'Packaging', `<span class="input muted" style="width:110px;margin-left:auto;justify-content:flex-end">each</span>`, `<span class="input muted" style="width:110px;margin-left:auto;justify-content:flex-end">$</span>`, '—'],
    [cell2('Paper bag, large', 'Pack &amp; Co'), 'Packaging', `<span class="input muted" style="width:110px;margin-left:auto;justify-content:flex-end">each</span>`, `<span class="input muted" style="width:110px;margin-left:auto;justify-content:flex-end">$</span>`, '—'],
  ],
)}
</div>
<div class="card pad row" style="justify-content:space-between"><div class="row" style="gap:32px"><div><div class="sub">Opening stock so far</div><div class="num semi" style="font-size:24px">$11,036.40</div></div><div class="small muted" style="max-width:420px">On posting: Inventory - food +$7,812.10, Inventory - beverage +$2,990.15, Inventory - packaging +$234.15. Owner's equity +$11,036.40.</div></div>${btn('Post opening stock', 'p off')}</div>`,
});

// ─── 9. Blind count (tablet browser) ────────────────────────────────────────
const area = (name, done, total, on) => `<div class="row" style="justify-content:space-between;padding:12px 14px;border-radius:10px;border:1px solid ${on ? 'var(--primary)' : 'var(--border)'};background:${on ? 'var(--primary-soft)' : 'var(--surface)'}"><span class="semi">${name}</span><span class="num ${on ? '' : 'muted'}">${done}/${total}</span></div>`;
const pad = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', '⌫'].map((k) => `<span style="height:56px;border-radius:10px;border:1px solid var(--border);background:var(--surface);display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:500">${k}</span>`).join('');
boards['count-blind'] = tablet({
  crumb: 'Inventory · Count of 21 Dec · Camden High St',
  title: 'Counting: Walk-in fridge',
  body: `
<div class="note info">${icon('eye', 18, 'var(--info)')}<div><b>Blind count.</b> What the system expects is hidden until you submit the count, so you count what is really on the shelf.</div></div>
<div style="display:grid;grid-template-columns:260px minmax(0,1fr) 300px;gap:16px;flex:1;min-height:0">
<div style="display:flex;flex-direction:column;gap:8px">${area('Walk-in fridge', 12, 18, true)}${area('Dry store', 0, 44, false)}${area('Bar', 0, 25, false)}${area('Freezer', 0, 22, false)}${area('Packaging', 0, 8, false)}
<div style="flex:1"></div><div class="small muted">12 of 117 counted · started 21:40 by Marco R.</div></div>
<div class="card" style="overflow:hidden">
${table(
  [['Stock item'], ['Counted', 'r']],
  [
    [cell2('Mozzarella fior di latte', 'kg'), `<span class="num semi">14.0</span>`],
    [cell2('Parmigiano Reggiano', 'kg'), `<span class="num semi">3.1</span>`],
    [cell2('Guanciale', 'kg'), `<span class="input" style="width:140px;margin-left:auto;justify-content:flex-end;border-color:var(--primary);border-width:2px;height:48px;font-size:20px">1.5</span>`],
    [cell2('Ricotta', 'kg'), `<span class="muted">Tap to count</span>`],
    [cell2('Fresh basil', 'kg'), `<span class="muted">Tap to count</span>`],
    [cell2('Cream', 'L'), `<span class="muted">Tap to count</span>`],
  ],
)}
</div>
<div style="display:flex;flex-direction:column;gap:10px"><div class="sub">Guanciale · kg</div><div class="input lg num" style="justify-content:flex-end">1.5</div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${pad}</div>${btn('Next item', 'p lg')}</div>
</div>
<div class="row" style="justify-content:space-between"><span class="small muted">${icon('lock', 14)} Needs <b>inventory:count</b>. Anything left blank counts as zero only if you choose that.</span><div class="row">${btn('Save and leave', 'lg')}${btn('Submit count', 'p lg off')}</div></div>`,
});

// ─── 10. Count review ───────────────────────────────────────────────────────
boards['count-review'] = hq({
  active: 'Inventory',
  crumb: 'Inventory · Counts',
  title: 'Count of 21 Dec: review',
  actions: `${btn('Recount selected', '')}${btn('Approve and post', 'p', 'check')}`,
  body: `
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Items counted', '142', 'By Marco R. and Ana C.')}
${tile('Different from expected', '17', '125 matched')}
${tile('Net difference', '−$212.40', 'Loss · tolerance $150.00')}
${tile('Gains', '+$38.15', '5 items')}
</div>
<div class="note warning">${icon('warn', 18, 'var(--warning)')}<div><b>Over the tolerance.</b> The loss is $62.40 more than $150.00, so a manager must approve it. Marco R. counted; Ana C. approves.</div></div>
<div class="card" style="overflow:hidden">
${table(
  [['Stock item'], ['Expected', 'r'], ['Counted', 'r'], ['Difference', 'r'], ['Value', 'r'], ['']],
  [
    [cell2('Guanciale', 'Walk-in fridge'), '1.8 kg', '1.5 kg', '−0.3 kg', '<span style="color:var(--danger)">−$5.52</span>', `<span class="sub">Recount</span>`],
    [cell2('Fresh basil', 'Walk-in fridge'), '0.4 kg', '0.1 kg', '−0.3 kg', '<span style="color:var(--danger)">−$6.60</span>', ''],
    [cell2('Espresso beans', 'Dry store'), '6.5 kg', '5.0 kg', '−1.5 kg', '<span style="color:var(--danger)">−$28.50</span>', ''],
    [cell2('House red (Montepulciano)', 'Bar'), '18 each', '16 each', '−2 each', '<span style="color:var(--danger)">−$14.20</span>', ''],
    [cell2('Parmigiano Reggiano', 'Walk-in fridge'), '3.2 kg', '3.4 kg', '+0.2 kg', '<span style="color:var(--success)">+$4.90</span>', ''],
    [cell2('Takeaway box 12 in', 'Packaging'), '240 each', '225 each', '−15 each', '<span style="color:var(--danger)">−$4.65</span>', ''],
  ],
)}
</div>
<div style="display:grid;grid-template-columns:1fr 380px;gap:16px">
<div class="card pad"><div class="h2" style="margin-bottom:8px">What posting does</div><div class="kv"><span>Debit 5100 Waste and spoilage (losses)</span><span class="num">$250.55</span><span>Credit 1200 / 1210 / 1220 Inventory (losses)</span><span class="num">$250.55</span><span>Debit inventory, credit 5100 (gains)</span><span class="num">$38.15</span></div></div>
<div class="card pad"><div class="h2" style="margin-bottom:8px">Manager approval</div><div class="row" style="gap:8px"><span class="input grow">Ana C.</span><span class="input" style="width:140px">••••</span></div><div class="sub" style="margin-top:6px">PIN of someone with <b>inventory:count</b> and manage rights</div></div>
</div>`,
});

// ─── 11. Waste ──────────────────────────────────────────────────────────────
boards['waste'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Waste',
  actions: `${btn('Log waste', 'p', 'plus')}`,
  body: `
${tabs(INV_TABS, 'Waste')}
<div class="card" style="overflow:hidden;flex:1">
${table(
  [['When'], ['Stock item'], ['Quantity', 'r'], ['Cost', 'r'], ['Reason'], ['Logged by']],
  [
    ['Today 12:05', 'Mozzarella fior di latte', '0.40 kg', '$3.85', pill('warning', 'Spoiled'), 'Marco R.'],
    ['Today 11:30', 'Fresh basil', '0.10 kg', '$2.20', pill('warning', 'Spoiled'), 'Marco R.'],
    ['Yesterday 22:40', 'House red (Montepulciano)', '1 each', '$7.10', pill('info', 'Dropped'), 'Priya S.'],
    ['Yesterday 21:10', 'Pizza dough ball', '6 each', '$3.48', pill('muted', 'Overproduced'), 'Marco R.'],
    ['19 Dec 17:00', 'Chicken thigh', '1.20 kg', '$7.80', pill('success', 'Staff meal'), 'Ana C.'],
  ],
)}
</div>
<div style="position:absolute;inset:0;background:rgba(15,23,42,.45)"></div>
<div class="card" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:520px;padding:24px;display:flex;flex-direction:column;gap:16px;box-shadow:0 20px 50px rgba(15,23,42,.25)">
<div class="row" style="justify-content:space-between"><span class="h2" style="font-size:18px">Log waste</span><span class="muted">✕</span></div>
<div><div class="label">Stock item</div><div class="input">${icon('search', 16, 'var(--text-muted)')}Mozzarella fior di latte</div></div>
<div class="row" style="gap:12px"><div class="grow"><div class="label">Quantity</div><div class="input num" style="justify-content:space-between"><span>0.40</span><span class="muted">kg</span></div></div><div class="grow"><div class="label">Cost</div><div class="input num muted">$3.85 at average cost</div></div></div>
<div><div class="label">Reason</div>${filter(['Spoiled', 'Dropped', 'Overproduced', 'Staff meal', 'Other'], 'Spoiled')}</div>
<div><div class="label">Note (optional)</div><div class="input muted">Left out of the fridge overnight</div></div>
<div class="row" style="justify-content:space-between"><span class="small muted">Posts: Waste and spoilage +$3.85, Inventory −$3.85</span><div class="row">${btn('Cancel')}${btn('Log waste', 'p')}</div></div>
</div>`,
});

// ─── 12. Reports ────────────────────────────────────────────────────────────
boards['inventory-reports'] = hq({
  active: 'Reports',
  crumb: 'Reports · Inventory',
  title: 'Theoretical vs actual',
  actions: `${btn('Export CSV', '')}`,
  body: `
${tabs(['Stock value', 'Usage', 'Theoretical vs actual', 'Waste', 'Price changes'], 'Theoretical vs actual')}
<div class="row" style="justify-content:space-between"><div class="row">${filter(['Last 7 days', 'Last 30 days', 'Since last count'], 'Since last count')}</div><span class="muted">9 Dec to 21 Dec · Camden High St</span></div>
<div class="tiles" style="grid-template-columns:repeat(4,1fr)">
${tile('Theoretical cost of sales', '$6,142.30', '28.4% of sales · from recipes × sales')}
${tile('Actual cost of sales', '$6,481.75', '30.0% of sales · opening + purchases − closing')}
${tile('Difference', '−$339.45', 'More used than sales explain · 1.6 points')}
${tile('Sold without a recipe', '11 items', '<a href="#">See Needs attention</a>')}
</div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden;align-self:start">
${table(
  [['Stock item'], ['Should have used', 'r'], ['Actually used', 'r'], ['Difference', 'r'], ['Value', 'r']],
  [
    ['Mozzarella fior di latte', '48.5 kg', '52.1 kg', '+3.6 kg', '<span style="color:var(--danger)">−$34.63</span>'],
    ['Espresso beans', '12.0 kg', '13.4 kg', '+1.4 kg', '<span style="color:var(--danger)">−$26.60</span>'],
    ['Guanciale', '6.2 kg', '6.9 kg', '+0.7 kg', '<span style="color:var(--danger)">−$12.88</span>'],
    ['San Pellegrino 750 ml', '84 each', '86 each', '+2 each', '<span style="color:var(--danger)">−$2.90</span>'],
    ['Extra virgin olive oil', '14.4 L', '14.1 L', '−0.3 L', '<span style="color:var(--success)">+$3.54</span>'],
    ['Takeaway box 12 in', '131 each', '146 each', '+15 each', '<span style="color:var(--danger)">−$4.65</span>'],
  ],
)}
</div>
<div class="card pad"><div class="h2" style="margin-bottom:12px">Waste by reason</div>
${[['Spoiled', 62, '$118.40'], ['Overproduced', 28, '$54.10'], ['Staff meal', 22, '$41.90'], ['Dropped', 14, '$26.30']].map(([n, p, v]) => `<div style="margin-bottom:12px"><div class="row small" style="justify-content:space-between"><span>${n}</span><span class="num muted">${v}</span></div><div class="bar"><i style="width:${p}%"></i></div></div>`).join('')}
<div class="sep" style="margin:8px 0 12px"></div><div class="row" style="justify-content:space-between"><span class="semi">Total waste</span><span class="num semi">$240.70</span></div></div>
</div>`,
});

// ─── 13. Needs attention ────────────────────────────────────────────────────
boards['needs-attention'] = hq({
  active: 'Inventory',
  crumb: 'Inventory',
  title: 'Needs attention',
  body: `
${tabs(INV_TABS, 'Needs attention')}
<div class="tiles" style="grid-template-columns:repeat(3,1fr)">
${tile('Sold without a recipe', '11', 'Their ingredients are not taken out of stock')}
${tile('Sales that could not deduct', '3', 'This week · the sales were still posted')}
${tile('Negative stock', '2', 'Counts or deliveries are missing')}
</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;flex:1;min-height:0">
<div class="card" style="overflow:hidden;align-self:start"><div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">Sold without a recipe</span><span class="sub">last 7 days</span></div>
${table(
  [['Menu item'], ['Sold', 'r'], ['Sales', 'r'], ['']],
  [
    ['Burrata with peaches', '42', '$588.00', '<a href="#">Add recipe</a>'],
    ['Affogato', '37', '$222.00', '<a href="#">Add recipe</a>'],
    ['Seasonal soup', '29', '$232.00', '<a href="#">Add recipe</a>'],
    ['House lemonade', '64', '$256.00', '<a href="#">Add recipe</a>'],
    ['Kids pasta', '18', '$144.00', '<a href="#">Add recipe</a>'],
  ],
)}
</div>
<div style="display:flex;flex-direction:column;gap:16px">
<div class="card" style="overflow:hidden"><div class="pad row" style="justify-content:space-between;border-bottom:1px solid var(--border)"><span class="h2">Sales that could not deduct</span><span class="sub">the sale itself posted</span></div>
${table(
  [['Order'], ['Why'], ['']],
  [
    [cell2('#318', 'Today 19:42'), 'Recipe uses “Burrata”, which was archived', '<a href="#">Fix recipe</a>'],
    [cell2('#296', '20 Dec 20:11'), 'Recipe uses “Burrata”, which was archived', '<a href="#">Fix recipe</a>'],
    [cell2('#271', '19 Dec 13:02'), 'Stock item has no unit', '<a href="#">Open item</a>'],
  ],
)}
<div class="pad small muted" style="border-top:1px solid var(--border)">After fixing the recipe, <a href="#">re-run deductions</a> for these dates (adds corrections; nothing is edited).</div></div>
<div class="card" style="overflow:hidden"><div class="pad h2" style="border-bottom:1px solid var(--border)">Negative stock</div>
${table(
  [['Stock item'], ['On hand', 'r'], ['']],
  [
    [cell2('Oat milk', 'Metro Beverage'), '<span style="color:var(--danger)">−2.0 L</span>', '<a href="#">Receive or count</a>'],
    [cell2('Chicken thigh', 'Greco Foods'), '<span style="color:var(--danger)">−0.6 kg</span>', '<a href="#">Receive or count</a>'],
  ],
)}</div>
</div></div>`,
});
