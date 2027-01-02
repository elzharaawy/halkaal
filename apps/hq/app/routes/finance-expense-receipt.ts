import { apiFile } from '../lib/api.server';
import type { Route } from './+types/finance-expense-receipt';

/** The receipt photo of an expense. The API checks who asks; nothing keeps a copy (`private, no-store`). */
export function loader({ params, context }: Route.LoaderArgs) {
  if (!/^[0-9a-f-]{36}$/.test(params.id)) throw new Response(null, { status: 404 });
  return apiFile(context, `/expenses/${params.id}/receipt`);
}
