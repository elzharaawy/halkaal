import type { OrderDetails } from '@tably/domain';
import { api } from '../lib/api.server';
import type { Route } from './+types/order-details';

export type OrderDetailsResult = { id: string } & (
  { order: OrderDetails; error?: undefined } | { order?: undefined; error: string }
);

/** One bill for the order panel; the API decides who sees which part of it. */
export async function loader({ params, context }: Route.LoaderArgs): Promise<OrderDetailsResult> {
  const { id } = params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return { id, error: 'Order not found' };
  const res = await api<OrderDetails>(context, `/orders/${id}/details`);
  return res.ok
    ? { id, order: res.data }
    : { id, error: res.error?.message ?? 'Could not load this order' };
}
