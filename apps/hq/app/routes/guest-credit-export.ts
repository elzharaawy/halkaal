import { dayText, WHOLE_BUSINESS } from '@tably/report-files';
import { CREDIT_FILTER_LABEL, guestCreditTables } from '@tably/domain';
import { loadGuestCredit } from '../lib/customers.server';
import { reportDownload } from '../lib/report-file.server';

import type { Route } from './+types/guest-credit-export';

/** Who owes what and how late, as the page shows it, as a file. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { list, filter, q } = await loadGuestCredit(request, context);
  return reportDownload(request, context, {
    title: 'Guest credit',
    location: WHOLE_BUSINESS,
    period: `As of ${dayText(list.today)}`,
    tables: guestCreditTables(list),
    filters: [`Shown: ${CREDIT_FILTER_LABEL[filter]}`, ...(q ? [`Search: ${q}`] : [])],
    businessId: list.businessId,
    fileName: `guest-credit-${list.today}`,
  });
}
