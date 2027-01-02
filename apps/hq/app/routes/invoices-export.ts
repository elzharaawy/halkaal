import { INVOICE_FILTER_LABEL, invoiceTables } from '@tably/domain';
import { periodText, WHOLE_BUSINESS } from '@tably/report-files';
import { loadInvoiceList } from '../lib/invoices.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/invoices-export';

/** The invoices as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { list, filter } = await loadInvoiceList(request, context);
  return reportDownload(request, context, {
    title: 'Invoices',
    location: WHOLE_BUSINESS,
    period: periodText(list.from, list.to),
    tables: invoiceTables(list),
    filters: filter === 'all' ? [] : [`Shown: ${INVOICE_FILTER_LABEL[filter]}`],
    businessId: list.businessId,
    fileName: `invoices-${list.from}-to-${list.to}`,
  });
}
