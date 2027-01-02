import { modifierTables, type ModifierReport } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadOperations } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-modifiers-export';

/** Modifier sales as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId } = await loadOperations<ModifierReport>(
    request,
    context,
    'sales-modifiers',
  );
  return reportDownload(request, context, {
    ...rangeParts('Modifier sales', report, modifierTables(report)),
    businessId: report.businessId,
    locationId,
    fileName: `modifier-sales-${report.from}-to-${report.to}`,
  });
}
