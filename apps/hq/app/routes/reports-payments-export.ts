import { paymentRows } from '@tably/domain';
import { csvOf } from '../lib/sales-report';
import { loadPayments } from '../lib/sales-report.server';
import type { Route } from './+types/reports-payments-export';

/** Every payment and refund the page's filters leave, as CSV. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadPayments(request, context, true);
  return new Response(csvOf(paymentRows(report)), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="payments-${report.from}-to-${report.to}.csv"`,
    },
  });
}
