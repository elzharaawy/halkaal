// Loyalty boards: the HQ shell and the terminal of the customer boards, with the sidebar in HQ's own names and order.
export * from '../../09 customers and discounts/tools/lib.mjs';
import { hq as shell } from '../../09 customers and discounts/tools/lib.mjs';

const ORDER = ['Operations', 'Menus', 'CRM', 'Inventory', 'Purchasing', 'Reports', 'Finance', 'HR', 'Devices', 'Settings'];
const NAME = { CRM: 'Customers', HR: 'Staff' };

/** The HQ page; the module is always Customers. */
export function hq(options) {
  const html = shell({ ...options, active: 'CRM' });
  const links = html.match(/<a href="#" class="(?:on)?"><svg.*?<\/a>/g);
  const sorted = ORDER.map((n) => links.find((l) => l.endsWith(`</svg>${n}</a>`)).replace(`${n}</a>`, `${NAME[n] ?? n}</a>`));
  return html.replace(links.join(''), sorted.join(''));
}
