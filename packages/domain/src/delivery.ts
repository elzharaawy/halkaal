import { z } from 'zod';

/*
 * A delivery is a takeaway that somebody brings: no table, the same prices and tax, paid on the till. It carries who it
 * goes to. Those details are a guest's: on the open order and the receipt only, never in the kitchen's answers, a list, a
 * log or the books, and gone `GUEST_DATA_RETENTION_DAYS` after the order, like an online guest's.
 */

export const MAX_DELIVERY_NAME = 60;
export const MAX_DELIVERY_ADDRESS = 200;

const digits = (s: string) => s.replace(/\D/g, '').length;

/** As the order keeps it. In lists the phone number and the address are left empty (`withoutContact`). */
export const deliverySchema = z.object({
  name: z.string(),
  phone: z.string(),
  address: z.string(),
});
export type Delivery = z.infer<typeof deliverySchema>;

/** As staff type it: all three are needed. */
export const deliveryInputSchema = z.object({
  name: z.string().trim().min(1, 'Type a name').max(MAX_DELIVERY_NAME),
  phone: z
    .string()
    .trim()
    .min(1, 'Type a phone number')
    .max(30)
    .regex(/^[+0-9 ().-]*$/, 'Use digits, spaces and + ( ) . -')
    .refine((s) => digits(s) >= 7, 'That phone number is too short'),
  address: z.string().trim().min(1, 'Type an address').max(MAX_DELIVERY_ADDRESS),
});

/** "Lucia" of "Lucia Rossi": all the kitchen is told about a guest. */
export const guestFirstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/** An order whose guest's details are due: no details and no notes, which may name them. Amounts and items stay. */
export const withoutGuest = <
  L extends { note: string | null },
  T extends { note: string | null; lines: readonly L[]; delivery?: Delivery | null | undefined },
>(
  order: T,
): T => ({
  ...order,
  delivery: null,
  note: null,
  lines: order.lines.map((l) => ({ ...l, note: null })),
});

/** An order for a list: who it goes to, not where or how to reach them. */
export const withoutContact = <T extends { delivery?: Delivery | null | undefined }>(
  order: T,
): T =>
  order.delivery ? { ...order, delivery: { ...order.delivery, phone: '', address: '' } } : order;
