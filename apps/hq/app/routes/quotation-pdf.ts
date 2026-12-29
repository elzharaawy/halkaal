import { apiFile } from '../lib/api.server';
import type { Route } from './+types/quotation-pdf';

/** The version last sent, as a PDF. The API checks who asks. */
export function loader({ params, context }: Route.LoaderArgs) {
  if (!/^[0-9a-f-]{36}$/.test(params.id)) throw new Response(null, { status: 404 });
  return apiFile(context, `/quotations/${params.id}/pdf`, 'attachment');
}
