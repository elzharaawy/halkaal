import { z } from 'zod';
import { formatMinor } from './money';
import { approvalSchema, reasonSchema } from './payments';
import { formatRate } from './pricing';
import { uuidSchema } from './schemas';

/*
 * Staff discounts (docs/promotions-plan.md): a % or an amount off an item or the whole bill, chosen from a list made in HQ.
 * It comes off before tax, never leaves nothing to pay (that is Complimentary), and is kept on the bill as it was given.
 */

export const DISCOUNT_KINDS = ['percent', 'amount'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

/** What staff may give without a manager until HQ changes it: 10%, at most $10.00 a bill. */
export const DEFAULT_DISCOUNT_LIMIT = { ppm: 100_000, maxMinor: 1_000 } as const;
export const discountLimitSchema = z.object({
  /** Of the item or bill it is given on, and of the bill for all of them together (parts per million). */
  ppm: z.number().int().min(0).max(999_999),
  /** For all staff discounts on a bill together. */
  maxMinor: z.number().int().min(0).max(10_000_000),
});
export type DiscountLimit = z.infer<typeof discountLimitSchema>;

/** A % is in parts per million (100_000 = 10%), an amount in cents. */
const valueFits = (d: { kind: DiscountKind; value: number }) =>
  d.kind === 'amount' || d.value < 1_000_000;
const TOO_MUCH = '100% off is not a discount: use Give free';

const fields = {
  name: z.string().trim().min(1, 'Give the discount a name').max(40),
  kind: z.enum(DISCOUNT_KINDS),
  value: z.number().int().min(1).max(10_000_000),
  /** Off until the owner turns it on: some states restrict discounts on alcohol. */
  includesAlcohol: z.boolean(),
};

export const discountSchema = z.object({ id: uuidSchema, ...fields, isActive: z.boolean() });
export type Discount = z.infer<typeof discountSchema>;

export const createDiscountSchema = z
  .object({ ...fields, includesAlcohol: z.boolean().default(false) })
  .refine(valueFits, { message: TOO_MUCH, path: ['value'] });
export type CreateDiscount = z.infer<typeof createDiscountSchema>;
/** The whole discount again, so a % can never be read as an amount. */
export const updateDiscountSchema = z
  .object({ ...fields, isActive: z.boolean() })
  .refine(valueFits, { message: TOO_MUCH, path: ['value'] });

export const discountListSchema = z.object({
  discounts: z.array(discountSchema),
  limit: discountLimitSchema,
});
export type DiscountList = z.infer<typeof discountListSchema>;

/** The list as the terminal has it, with the menu. */
export const posDiscountsSchema = z.object({
  list: z.array(discountSchema.omit({ isActive: true })),
  limit: discountLimitSchema,
});
export type PosDiscounts = z.infer<typeof posDiscountsSchema>;

/** A discount on a bill or an item, as it was given: changing the list later changes no bill. */
export const givenDiscountSchema = z.object({
  /** This gift's own id: what the audit inbox signs off. */
  id: uuidSchema,
  /** The one from the list; null = an amount typed by hand. */
  discountId: uuidSchema.nullable(),
  name: z.string().min(1).max(40),
  kind: z.enum(DISCOUNT_KINDS),
  value: z.number().int().min(1),
  includesAlcohol: z.boolean(),
  reason: z.string().max(200).nullable(),
  at: z.string(),
  byName: z.string().min(1),
  approvedByName: z.string().nullable(),
  /** Given by staff within this limit: it never grows past it. Null: a manager gave or approved it. */
  limit: discountLimitSchema.nullable(),
  /** Given after the guests had asked for the bill: a known way to take cash, so it is marked. */
  afterBill: z.boolean(),
});
export type GivenDiscount = z.infer<typeof givenDiscountSchema>;

/**
 * Discounts a line took along when it left a bill (docs/phase-10-plan.md §4), as amounts: what it had off then, for how many
 * charged. Fewer charged since: less off, never more.
 */
export const carriedDiscountsSchema = z.object({
  /** It has no share in the discount of the whole bill it is on now. */
  apart: z.boolean(),
  shares: z.array(
    z.object({
      given: givenDiscountSchema,
      /** `item`: its own discount, when the line was cut in two. */
      on: z.enum(['bill', 'item']),
      amountMinor: z.number().int().min(0),
      quantity: z.number().int().positive(),
    }),
  ),
});
export type CarriedDiscounts = z.infer<typeof carriedDiscountsSchema>;

export const giveDiscountSchema = z
  .object({
    version: z.number().int().optional(),
    /** Left out: the whole bill. */
    lineId: uuidSchema.nullish(),
    /** From the list, or null for one typed by hand (a manager's). */
    discountId: uuidSchema.nullable(),
    /** What the person saw: when the list says something else by now, nothing is given (409 `DISCOUNT_CHANGED`). */
    kind: z.enum(DISCOUNT_KINDS),
    value: z.number().int().min(1).max(10_000_000),
    reason: reasonSchema.nullish(),
    approval: approvalSchema.optional(),
  })
  .refine(valueFits, { message: TOO_MUCH, path: ['value'] });
export type GiveDiscount = z.infer<typeof giveDiscountSchema>;
export const removeDiscountSchema = z.object({
  version: z.number().int().optional(),
  lineId: uuidSchema.nullish(),
});

/** Reasons offered when a manager must approve. */
export const DISCOUNT_REASONS = ['Food was cold', 'Wrong dish', 'Long wait'] as const;
export const OTHER_DISCOUNT = 'Discount';

/** "10%" or "$2.00". */
export const discountValue = (d: { kind: DiscountKind; value: number }): string =>
  d.kind === 'percent' ? formatRate(d.value) : formatMinor(d.value);
/** "Regular guest 10%"; an amount shows beside it anyway. */
export const discountLabel = (d: { name: string; kind: DiscountKind; value: number }): string =>
  d.kind === 'percent' ? `${d.name} ${formatRate(d.value)}` : d.name;
/** "10%, at most $10.00". */
export const limitLabel = (l: DiscountLimit): string =>
  `${formatRate(l.ppm)}, at most ${formatMinor(l.maxMinor)}`;
