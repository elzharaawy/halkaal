import type {
  ComplimentaryReport,
  CoversReport,
  KitchenReport,
  VoidsRefundsReport,
} from '@tably/domain';
import { complimentaryRows, coversRows, kitchenRows, voidsRows } from '../lib/operations-report';
import { csvOf } from '../lib/sales-report';
import { loadOperations } from '../lib/sales-report.server';
import type { Route } from './+types/reports-operations-export';

const csv = (rows: string[][], name: string) =>
  new Response(csvOf(rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}.csv"`,
    },
  });

/** An operations report as CSV: `covers`, `kitchen-times`, `voids-refunds` or `complimentary` (same query as the page). */
export async function loader({ request, context, params }: Route.LoaderArgs) {
  switch (params.report) {
    case 'covers': {
      const { report } = await loadOperations<CoversReport>(request, context, 'covers');
      return csv(coversRows(report), `covers-${report.from}-to-${report.to}`);
    }
    case 'kitchen-times': {
      const { report } = await loadOperations<KitchenReport>(request, context, 'kitchen-times');
      return csv(kitchenRows(report), `kitchen-times-${report.from}-to-${report.to}`);
    }
    case 'voids-refunds': {
      const { report } = await loadOperations<VoidsRefundsReport>(
        request,
        context,
        'voids-refunds',
      );
      return csv(voidsRows(report), `voids-refunds-${report.from}-to-${report.to}`);
    }
    case 'complimentary': {
      const { report } = await loadOperations<ComplimentaryReport>(
        request,
        context,
        'complimentary',
      );
      return csv(complimentaryRows(report), `complimentary-${report.from}-to-${report.to}`);
    }
    default:
      throw new Response('Unknown report', { status: 404 });
  }
}
