import { z } from 'zod';

export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_TYPE_LABEL: Record<OrderType, string> = {
  dine_in: 'Dine in',
  takeaway: 'Takeaway',
  delivery: 'Delivery',
};
/** Left out by an older Relay: what has no table is a takeaway then. */
export const maybeOrderType = z.enum(ORDER_TYPES).nullish();

/** Where an order is for: "Table 5", "Takeaway", "Delivery". */
export const orderPlace = (o: {
  type?: string | null | undefined;
  tableName: string | null;
}): string =>
  o.tableName ? `Table ${o.tableName}` : o.type === 'delivery' ? 'Delivery' : 'Takeaway';
