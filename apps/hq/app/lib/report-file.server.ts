import { REPORT_FORMATS, reportCsv, type ReportFormat, type ReportHeader } from '@tably/domain';
import { reportDocument, reportFile, type ReportParts } from '@tably/report-files';
import { apiOrThrow, type Ctx } from './api.server';

/** The file asked for by the Export menu (`?format=csv|xlsx|pdf`; without it a CSV, as links from before expect). */
export function formatOf(request: Request): ReportFormat {
  const raw = new URL(request.url).searchParams.get('format') ?? 'csv';
  const format = REPORT_FORMATS.find((f) => f === raw);
  if (!format) throw new Response('Unknown format', { status: 400 });
  return format;
}

export const download = (body: string | Uint8Array, contentType: string, fileName: string) =>
  new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    headers: {
      'content-type': contentType,
      'content-disposition': `attachment; filename="${fileName}"`,
    },
  });

/**
 * A report as a download. Its rows come from the page's own loader, so the filters, the totals and what the person may
 * see are the page's.
 */
export async function reportDownload(
  request: Request,
  context: Ctx,
  report: ReportParts & {
    businessId: string;
    /** The location shown, for its clock; `all` for several. */
    locationId?: string;
    /** Without the extension. */
    fileName: string;
  },
): Promise<Response> {
  const format = formatOf(request);
  const { businessId, locationId, fileName, ...parts } = report;
  if (format === 'csv')
    return download(reportCsv(parts.tables), 'text/csv; charset=utf-8', `${fileName}.csv`);
  const header = await apiOrThrow<ReportHeader>(
    context,
    `/businesses/${businessId}/report-header${locationId && locationId !== 'all' ? `?locationId=${locationId}` : ''}`,
  );
  const file = await reportFile(format, reportDocument(parts, header));
  return download(file.body, file.contentType, `${fileName}.${format}`);
}
