import { dayText, WHOLE_BUSINESS } from '@tably/report-files';
import { CUSTOMER_FILTER_LABEL, customerTables } from '@tably/domain';
import { loadCustomers } from '../lib/customers.server';
import { reportDownload } from '../lib/report-file.server';

import type { Route } from './+types/customers-export';

/** Every customer the page's filter and search leave, as a file. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { list, filter, q } = await loadCustomers(request, context, true);
  return reportDownload(request, context, {
    title: 'Customers',
    location: WHOLE_BUSINESS,
    period: `As of ${dayText(list.today)}`,
    tables: customerTables(list),
    filters: [
      ...(filter === 'all' ? [] : [`Shown: ${CUSTOMER_FILTER_LABEL[filter]}`]),
      ...(q ? [`Search: ${q}`] : []),
    ],
    businessId: list.businessId,
    fileName: `customers-${list.today}`,
  });
}
