import { z } from 'zod';
import { maybeOrderType, orderPlace } from './order-types';
import { uuidSchema } from './schemas';

/*
 * A manager's PIN typed on a tablet while its Relay was out of reach is only checked when the Relay is back. When it is
 * refused, nothing of the change is kept (a bill given free stays open and unpaid, cash is not taken off the drawer),
 * and a manager has to hear of it: on every terminal and in HQ, each until a manager there says they have seen it.
 */

export const APPROVAL_ALERT_KINDS = ['comp', 'cash_out', 'discount'] as const;

const facts = {
  /** The change's command id: a repeat of the change is the same refusal. */
  id: uuidSchema,
  kind: z.enum(APPROVAL_ALERT_KINDS),
  orderId: uuidSchema.nullable(),
  orderNumber: z.number().int().nullable(),
  /** Null: no table, or cash from the drawer. */
  tableName: z.string().nullable(),
  orderType: maybeOrderType,
  /** What the guest still owes for it, with tax; or the cash taken out. Null when it could not be worked out. */
  amountMinor: z.number().int().nullable(),
  /** "the whole bill", "2 × Lasagne", the cash's reason. */
  what: z.string().min(1).max(500),
  reason: z.string().max(200),
  staffName: z.string(),
  /** Whose PIN it was meant to be. */
  managerName: z.string(),
  /** Why it was refused, like "Incorrect PIN". */
  refusal: z.string(),
  /** When the staff member did it on the tablet, and when the Relay refused it. */
  occurredAt: z.iso.datetime({ offset: true }),
  refusedAt: z.iso.datetime({ offset: true }),
};

/** As the Relay keeps it and tells the cloud and its terminals. */
export const approvalAlertSchema = z.object(facts);
export type ApprovalAlert = z.infer<typeof approvalAlertSchema>;
export const approvalAlertsSchema = z.object({ alerts: z.array(approvalAlertSchema) });

/** As HQ shows it. */
export const hqApprovalAlertSchema = z.object({
  ...facts,
  locationId: uuidSchema,
  locationName: z.string(),
  timezone: z.string(),
});
export type HqApprovalAlert = z.infer<typeof hqApprovalAlertSchema>;
export const hqApprovalAlertsSchema = z.object({ alerts: z.array(hqApprovalAlertSchema) });

/** Where it was: "table 5", "takeaway #12", "the cash drawer". */
export const alertPlace = (
  a: Pick<ApprovalAlert, 'kind' | 'tableName' | 'orderNumber' | 'orderType'>,
): string =>
  a.kind === 'cash_out'
    ? 'the cash drawer'
    : a.tableName
      ? `table ${a.tableName}`
      : `${orderPlace({ type: a.orderType, tableName: null }).toLowerCase()}${a.orderNumber ? ` #${a.orderNumber}` : ''}`;

/** What the manager should know now. */
export const alertOutcome = (a: Pick<ApprovalAlert, 'kind'>): string =>
  a.kind === 'cash_out'
    ? 'The cash out was not recorded: the drawer will be short if the cash was taken.'
    : a.kind === 'discount'
      ? 'The discount was not given: the bill is at its full price.'
      : 'Nothing was given free: the bill is still open and unpaid.';

/** The refusal inside a sentence: "incorrect PIN". */
export const alertRefusal = (a: Pick<ApprovalAlert, 'refusal'>): string =>
  a.refusal.charAt(0).toLowerCase() + a.refusal.slice(1);
