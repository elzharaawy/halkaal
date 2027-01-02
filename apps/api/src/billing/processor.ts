import type { PlanKey } from '@tably/domain';

/**
 * The payment processor behind Tably's own subscriptions (phase 7 §2, §14.2). Everything in Tably talks to this
 * interface; only an adapter knows a processor. `fake.ts` runs development, the tests and e2e; `stripe.ts` is the only
 * file that knows Stripe (test mode only). A processor for a country Stripe does not serve is another adapter.
 */
export interface PaymentProcessor {
  readonly name: 'fake' | 'stripe';
  /** A hosted page where the owner types a card and confirms the plan; the processor then sends webhooks. */
  createCheckout(input: CheckoutInput): Promise<{ url: string; customerId: string }>;
  /** A hosted page to change the card, see invoices or cancel. */
  createPortal(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** Check a webhook's signature and read it; throws `WebhookSignatureError` when it is not the processor's. */
  readWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): ProcessorEvent;
  /** The subscription as the processor has it now: webhooks only say that something changed (they may come late or twice). */
  getSubscription(subscriptionId: string): Promise<ProcessorSubscription | null>;
  listInvoices(customerId: string): Promise<ProcessorInvoice[]>;
}

export interface CheckoutInput {
  orgId: string;
  /** The processor's customer for this organisation, if it has one already. */
  customerId: string | null;
  email: string | null;
  organisationName: string;
  planKey: PlanKey;
  /** The plan's price id at the processor (Stripe needs it; the fake does not). */
  priceId: string | null;
  /** Price per location per month in cents, for the fake processor's page. */
  priceMinor: number;
  /** Venue locations to bill. */
  quantity: number;
  /** Keep the rest of the trial: the first charge waits until then. */
  trialEndsAt: Date | null;
  successUrl: string;
  cancelUrl: string;
}

export interface ProcessorEvent {
  id: string;
  type: string;
  created: Date;
  /** The subscription the event is about, when it is about one. */
  subscriptionId: string | null;
}

/** The processor's statuses, mapped. `incomplete`: checkout not finished, nothing changes in Tably. */
export type ProcessorStatus = 'trialing' | 'active' | 'past_due' | 'cancelled' | 'incomplete';

export interface ProcessorSubscription {
  id: string;
  customerId: string;
  /** From the metadata Tably put on it at checkout. */
  orgId: string | null;
  planKey: PlanKey | null;
  status: ProcessorStatus;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export interface ProcessorInvoice {
  id: string;
  date: Date;
  periodStart: Date | null;
  periodEnd: Date | null;
  amountMinor: number;
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  /** A link to the processor's PDF, when there is one. */
  pdfUrl: string | null;
}

export class WebhookSignatureError extends Error {
  override name = 'WebhookSignatureError';
}

/** Signed webhooks older than this are refused (a replayed old request). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
