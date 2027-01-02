import { segmentTables, segmentText } from '@tably/domain';
import { dayText, WHOLE_BUSINESS } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadSegment } from '../lib/segments.server';
import type { Route } from './+types/customer-segment-export';

/** Everybody in the segment that the page's filter and search leave, as a file. */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { segment: s, agreed, q } = await loadSegment(request, context, params.segmentId, true);
  return reportDownload(request, context, {
    title: `Customer segment: ${s.name}`,
    location: WHOLE_BUSINESS,
    period: `As of ${dayText(s.today)}`,
    tables: segmentTables(s),
    filters: [
      segmentText(s.rules),
      ...(agreed ? ['Shown: agreed to offers by e-mail'] : []),
      ...(q ? [`Search: ${q}`] : []),
    ],
    businessId: s.businessId,
    fileName: `customer-segment-${s.today}`,
  });
}
