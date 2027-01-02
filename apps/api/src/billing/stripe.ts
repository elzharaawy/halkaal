import { PLAN_KEYS, type PlanKey } from '@tably/domain';
import type {
  CheckoutInput,
  PaymentProcessor,
  ProcessorEvent,
  ProcessorInvoice,
  ProcessorStatus,
  ProcessorSubscription,
} from './processor';
import { verifySignedPayload } from './signature';

/**
 * Stripe, **test mode only** (phase 7 §14.2). The only file in Tably that knows Stripe: its REST API over `fetch`
 * (no SDK), its webhook signature and its statuses. Keys come from the environment, never from code or git, and a
 * live key is refused here as well as in `config.ts`.
 */

const API = 'https://api.stripe.com/v1';
const TEST_SECRET = /^(sk|rk)_test_[A-Za-z0-9]+$/;
const WEBHOOK_SECRET = /^whsec_[A-Za-z0-9+/=]+$/;
/** Stripe refuses a `trial_end` less than two days ahead; a shorter rest of a trial is simply not carried over. */
const MIN_TRIAL_MS = 2 * 86_400_000 + 3_600_000;

export class StripeError extends Error {
  override name = 'StripeError';
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function assertStripeTestKeys(secretKey: string, webhookSecret: string): void {
  if (!TEST_SECRET.test(secretKey))
    throw new Error(
      'STRIPE_SECRET_KEY must be a Stripe test-mode key (sk_test_... or rk_test_...)',
    );
  if (!WEBHOOK_SECRET.test(webhookSecret))
    throw new Error('STRIPE_WEBHOOK_SECRET must be a webhook signing secret (whsec_...)');
}

/** Stripe's form encoding: nested keys in brackets (`line_items[0][price]`). */
export function formEncode(params: Record<string, unknown>, prefix = ''): string {
  const out: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === 'object' && !(value instanceof Date)) {
      const nested = Array.isArray(value)
        ? Object.fromEntries(value.map((v, i) => [String(i), v]))
        : (value as Record<string, unknown>);
      const inner = formEncode(nested, name);
      if (inner) out.push(inner);
    } else {
      const v = value instanceof Date ? Math.floor(value.getTime() / 1000) : value;
      out.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(v))}`);
    }
  }
  return out.join('&');
}

const STATUS: Record<string, ProcessorStatus> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  // A trial that ended without a card pauses the subscription: like a missed payment for Tably.
  paused: 'past_due',
  canceled: 'cancelled',
  incomplete_expired: 'cancelled',
  incomplete: 'incomplete',
};

const date = (seconds: unknown) => (typeof seconds === 'number' ? new Date(seconds * 1000) : null);
const planKeyOf = (v: unknown): PlanKey | null =>
  PLAN_KEYS.includes(v as PlanKey) ? (v as PlanKey) : null;

type Json = Record<string, unknown>;

export class StripeProcessor implements PaymentProcessor {
  readonly name = 'stripe' as const;

  constructor(
    private readonly secretKey: string,
    private readonly webhookSecret: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    assertStripeTestKeys(secretKey, webhookSecret);
  }

  async createCheckout(input: CheckoutInput) {
    if (!input.priceId)
      throw new StripeError(409, `The ${input.planKey} plan has no Stripe price id yet`);
    const customerId =
      input.customerId ??
      ((
        await this.call('POST', '/customers', {
          email: input.email ?? undefined,
          name: input.organisationName,
          metadata: { org_id: input.orgId },
        })
      ).id as string);
    const trial =
      input.trialEndsAt && input.trialEndsAt.getTime() - Date.now() > MIN_TRIAL_MS
        ? input.trialEndsAt
        : undefined;
    const session = await this.call('POST', '/checkout/sessions', {
      mode: 'subscription',
      customer: customerId,
      client_reference_id: input.orgId,
      line_items: [{ price: input.priceId, quantity: input.quantity }],
      subscription_data: {
        metadata: { org_id: input.orgId, plan_key: input.planKey },
        trial_end: trial,
      },
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    });
    return { url: session.url as string, customerId };
  }

  async createPortal({ customerId, returnUrl }: { customerId: string; returnUrl: string }) {
    const session = await this.call('POST', '/billing_portal/sessions', {
      customer: customerId,
      return_url: returnUrl,
    });
    return { url: session.url as string };
  }

  readWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): ProcessorEvent {
    verifySignedPayload(headers['stripe-signature'], this.webhookSecret, rawBody);
    const event = JSON.parse(rawBody) as {
      id: string;
      type: string;
      created: number;
      data?: { object?: Json };
    };
    return {
      id: event.id,
      type: event.type,
      created: new Date(event.created * 1000),
      subscriptionId: subscriptionIdOf(event.data?.object),
    };
  }

  async getSubscription(id: string): Promise<ProcessorSubscription | null> {
    let sub: Json;
    try {
      sub = await this.call('GET', `/subscriptions/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof StripeError && error.status === 404) return null;
      throw error;
    }
    return subscriptionOf(sub);
  }

  async listInvoices(customerId: string): Promise<ProcessorInvoice[]> {
    const list = await this.call(
      'GET',
      `/invoices?${formEncode({ customer: customerId, limit: 24 })}`,
    );
    return ((list.data as Json[] | undefined) ?? []).map(invoiceOf);
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    params?: Record<string, unknown>,
  ): Promise<Json> {
    const res = await this.fetcher(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        ...(params ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(params ? { body: formEncode(params) } : {}),
    });
    const body = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) {
      const message = (body.error as { message?: string } | undefined)?.message ?? res.statusText;
      throw new StripeError(res.status, `Stripe: ${message}`);
    }
    return body;
  }
}

/** The subscription an event is about: a subscription, a checkout session or an invoice (old and new API shapes). */
export function subscriptionIdOf(object: Json | undefined): string | null {
  if (!object) return null;
  if (object.object === 'subscription') return object.id as string;
  if (typeof object.subscription === 'string') return object.subscription;
  const parent = object.parent as { subscription_details?: { subscription?: unknown } } | undefined;
  const fromParent = parent?.subscription_details?.subscription;
  return typeof fromParent === 'string' ? fromParent : null;
}

export function subscriptionOf(sub: Json): ProcessorSubscription {
  const metadata = (sub.metadata ?? {}) as Record<string, string>;
  const item = ((sub.items as { data?: Json[] } | undefined)?.data ?? [])[0];
  return {
    id: sub.id as string,
    customerId:
      typeof sub.customer === 'string' ? sub.customer : ((sub.customer as Json)?.id as string),
    orgId: metadata.org_id ?? null,
    planKey: planKeyOf(metadata.plan_key),
    status: STATUS[sub.status as string] ?? 'incomplete',
    trialEndsAt: date(sub.trial_end),
    // Newer API versions keep the period on the item.
    currentPeriodEnd: date(sub.current_period_end ?? item?.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end === true,
  };
}

function invoiceOf(inv: Json): ProcessorInvoice {
  return {
    id: inv.id as string,
    date: date(inv.created) ?? new Date(0),
    periodStart: date(inv.period_start),
    periodEnd: date(inv.period_end),
    amountMinor: Number(inv.total ?? inv.amount_due ?? 0),
    status: (inv.status as ProcessorInvoice['status']) ?? 'draft',
    pdfUrl: typeof inv.invoice_pdf === 'string' ? inv.invoice_pdf : null,
  };
}
