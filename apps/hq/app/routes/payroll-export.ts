import type { PayrollExport } from '@tably/domain';
import { api } from '../lib/api.server';
import { csvCell } from '../lib/payroll';
import type { Route } from './+types/payroll-export';

/** The pay period's file for the payroll provider (`?format=csv`; Gusto's answers 409 until its template is in). */
export async function loader({ params, request, context }: Route.LoaderArgs) {
  const format = new URL(request.url).searchParams.get('format') ?? 'csv';
  const res = await api<PayrollExport>(context, `/pay-periods/${params.periodId}/payroll-export`, {
    query: { format },
  });
  if (!res.ok) throw new Response(res.error?.message ?? 'Cannot export', { status: res.status });
  const csv = [res.data.columns, ...res.data.rows]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
  return new Response(`\uFEFF${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${res.data.fileName}"`,
    },
  });
}
