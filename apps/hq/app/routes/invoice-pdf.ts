import { apiFile } from '../lib/api.server';
import type { Route } from './+types/invoice-pdf';

/** An issued invoice as a PDF, or a credit note of it (`?note=`). The API checks who asks. */
export function loader({ request, params, context }: Route.LoaderArgs) {
  const note = new URL(request.url).searchParams.get('note');
  const id = note ?? params.id;
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Response(null, { status: 404 });
  return apiFile(context, `/${note ? 'credit-notes' : 'invoices'}/${id}/pdf`, 'attachment');
}
