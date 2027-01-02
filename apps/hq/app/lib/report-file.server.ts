import { REPORT_FORMATS, reportCsv, type ReportFormat, type ReportHeader } from '@tably/domain';
import {
  PRINT_MAX_ROWS,
  reportDocument,
  reportFile,
  rowCount,
  type ReportParts,
} from '@tably/report-files';
import { apiOrThrow, type Ctx } from './api.server';

/** The file asked for by the Export menu (`?format=csv|xlsx|pdf`; without it a CSV, as links from before expect). */
export function formatOf(request: Request): ReportFormat {
  const raw = new URL(request.url).searchParams.get('format') ?? 'csv';
  const format = REPORT_FORMATS.find((f) => f === raw);
  if (!format) throw new Response('Unknown format', { status: 400 });
  return format;
}

export const download = (
  body: string | Uint8Array,
  contentType: string,
  fileName: string,
  how: 'attachment' | 'inline' = 'attachment',
) =>
  new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    headers: {
      'content-type': contentType,
      'content-disposition': `${how}; filename="${fileName}"`,
    },
  });

/** The Print button asks for the PDF to be opened (`&print=1`), not saved. */
const isPrint = (request: Request) => new URL(request.url).searchParams.get('print') === '1';

const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Print has every row or none. Called with the number of rows as soon as it is known, so a report that is too long is
 * refused before all of it is loaded. Nothing happens for a download.
 */
export function refuseToPrint(request: Request, rows: number): void {
  if (!isPrint(request) || rows <= PRINT_MAX_ROWS) return;
  const { pathname, searchParams } = new URL(request.url);
  searchParams.delete('print');
  searchParams.set('format', 'xlsx');
  const n = (x: number) => x.toLocaleString('en-US');
  const excel = escaped(`${pathname}?${searchParams.toString()}`);
  // Print opens in a tab of its own, outside HQ's layout: a page as plain as the message.
  throw new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Too many rows to print</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem}</style></head><body><h1>Too many rows to print</h1><p>This report has ${n(rows)} rows. Print takes up to ${n(PRINT_MAX_ROWS)}: choose fewer days, or <a href="${excel}">export to Excel</a>.</p><p>Close this tab to go back to the report.</p></body></html>`,
    { status: 422, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

/**
 * A report as a download, or opened to print. Its rows come from the page's own loader, so the filters, the totals and what the person may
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
  try {
    refuseToPrint(request, rowCount(parts.tables));
  } catch (refusal) {
    return refusal as Response;
  }
  if (format === 'csv')
    return download(reportCsv(parts.tables), 'text/csv; charset=utf-8', `${fileName}.csv`);
  const header = await apiOrThrow<ReportHeader>(
    context,
    `/businesses/${businessId}/report-header${locationId && locationId !== 'all' ? `?locationId=${locationId}` : ''}`,
  );
  const file = await reportFile(format, reportDocument(parts, header));
  return download(
    file.body,
    file.contentType,
    `${fileName}.${format}`,
    isPrint(request) ? 'inline' : 'attachment',
  );
}
