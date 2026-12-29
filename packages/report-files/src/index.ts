import { reportCsv, type ReportFormat } from '@tably/domain';
import { type ReportDocument } from './document';
import { reportPdf } from './pdf';
import { reportXlsx } from './xlsx';

export * from './document';
export * from './parts';
export { invoicePdf, quotationPdf } from './invoice';
export { reportPdf } from './pdf';
export { reportXlsx } from './xlsx';

export interface ReportFile {
  contentType: string;
  body: string | Uint8Array;
}

/** A report as the file asked for. The three hold the same rows. */
export async function reportFile(format: ReportFormat, doc: ReportDocument): Promise<ReportFile> {
  switch (format) {
    case 'csv':
      return { contentType: 'text/csv; charset=utf-8', body: reportCsv(doc.tables) };
    case 'xlsx':
      return {
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        body: reportXlsx(doc),
      };
    case 'pdf':
      return { contentType: 'application/pdf', body: await reportPdf(doc) };
  }
}
