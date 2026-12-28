import type { UninvoicedBills } from '@tably/domain';
import { apiOrThrow } from '../lib/api.server';
import type { Route } from './+types/invoice-bills';

/** Closed bills on a customer's account that no invoice lists yet, for the form. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const customerId = new URL(request.url).searchParams.get('customer') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(customerId)) throw new Response(null, { status: 404 });
  const { bills } = await apiOrThrow<UninvoicedBills>(
    context,
    `/customers/${customerId}/uninvoiced-bills`,
  );
  return { customerId, bills };
}
