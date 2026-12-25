import {
  complimentaryTables,
  coversTables,
  discountTables,
  kitchenTables,
  voidsKindOf,
  voidsTables,
  type ComplimentaryReport,
  type CoversReport,
  type DiscountsReport,
  type KitchenReport,
  type VoidsRefundsReport,
} from '@tably/domain';
import { rangeParts, type ReportParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadOperations } from '../lib/sales-report.server';
import type { Route } from './+types/reports-operations-export';

/** An operations report as a file: `covers`, `kitchen-times`, `voids-refunds`, `complimentary` or `discounts-given` (the page's query). */
export async function loader({ request, context, params }: Route.LoaderArgs) {
  const name = params.report;
  const file = async <
    T extends
      CoversReport | KitchenReport | VoidsRefundsReport | ComplimentaryReport | DiscountsReport,
  >(
    parts: (report: T, kind: string | null) => ReportParts,
  ) => {
    const { report, kind, locationId } = await loadOperations<T>(request, context, name);
    return reportDownload(request, context, {
      ...parts(report, kind),
      businessId: report.businessId,
      locationId,
      fileName: `${name}-${report.from}-to-${report.to}`,
    });
  };
  switch (name) {
    case 'covers':
      return file<CoversReport>((r) => rangeParts('Covers and table turns', r, coversTables(r)));
    case 'kitchen-times':
      return file<KitchenReport>((r) => rangeParts('Kitchen times', r, kitchenTables(r)));
    case 'voids-refunds':
      return file<VoidsRefundsReport>((r, raw) => {
        const kind = voidsKindOf(raw);
        return rangeParts(
          'Voids and refunds',
          r,
          voidsTables(r, kind),
          kind ? [`Only ${kind}s`] : [],
        );
      });
    case 'complimentary':
      return file<ComplimentaryReport>((r) =>
        rangeParts('Complimentary', r, complimentaryTables(r)),
      );
    case 'discounts-given':
      return file<DiscountsReport>((r) => rangeParts('Discounts', r, discountTables(r)));
    default:
      throw new Response('Unknown report', { status: 404 });
  }
}
