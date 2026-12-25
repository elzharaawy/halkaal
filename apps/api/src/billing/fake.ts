import { randomBytes } from 'node:crypto';
import type {
  CheckoutInput,
  PaymentProcessor,
  ProcessorEvent,
  ProcessorInvoice,
  ProcessorSubscription,
} from './processor';
import { signPayload, verifySignedPayload } from './signature';

/** Header the fake processor signs its webhooks with. */
export const FAKE_SIGNATURE_HEADER = 'tably-fake-signature';

const DAY_MS = 86_400_000;
const rid = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;

interface PendingCheckout {
  id: string;
  input: CheckoutInput;
  customerId: string;
  done: boolean;
}

/** Sends a signed webhook to Tably (the app wires it to its own webhook route). */
export type Deliver = (rawBody: string, headers: Record<string, string>) => Promise<void>;

/**
 * A payment processor that lives in memory (development, tests, e2e; never production). Same interface as a real
 * one: hosted checkout and portal pages (served by `routes/fake-processor.ts`), signed webhooks that only say what
 * changed, and the subscription read back on request. Its pages offer the processor's side of things: pay, a failed
 * payment, paying the open invoice, cancelling.
 */
export class FakeProcessor implements PaymentProcessor {
  readonly name = 'fake' as const;
  private readonly checkouts = new Map<string, PendingCheckout>();
  private readonly portals = new Map<string, { customerId: string; returnUrl: string }>();
  private readonly subscriptions = new Map<
    string,
    ProcessorSubscription & { priceMinor: number; quantity: number }
  >();
  private readonly invoices = new Map<string, (ProcessorInvoice & { subscriptionId: string })[]>();
  deliver: Deliver = async () => undefined;

  constructor(
    private readonly secret: string,
    /** Where the fake's pages are served, e.g. http://localhost:4000/api/v1/fake-processor. */
    private readonly pagesUrl: string,
  ) {}

  async createCheckout(input: CheckoutInput) {
    const customerId = input.customerId ?? rid('fcus');
    const id = rid('fcs');
    this.checkouts.set(id, { id, input, customerId, done: false });
    return { url: `${this.pagesUrl}/checkout/${id}`, customerId };
  }

  async createPortal({ customerId, returnUrl }: { customerId: string; returnUrl: string }) {
    const id = rid('fps');
    this.portals.set(id, { customerId, returnUrl });
    return { url: `${this.pagesUrl}/portal/${id}` };
  }

  readWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): ProcessorEvent {
    verifySignedPayload(headers[FAKE_SIGNATURE_HEADER], this.secret, rawBody);
    const body = JSON.parse(rawBody) as {
      id: string;
      type: string;
      created: number;
      subscription?: string;
    };
    return {
      id: body.id,
      type: body.type,
      created: new Date(body.created * 1000),
      subscriptionId: body.subscription ?? null,
    };
  }

  async getSubscription(id: string): Promise<ProcessorSubscription | null> {
    const sub = this.subscriptions.get(id);
    if (!sub) return null;
    const { priceMinor: _p, quantity: _q, ...rest } = sub;
    return { ...rest };
  }

  async listInvoices(customerId: string): Promise<ProcessorInvoice[]> {
    return (this.invoices.get(customerId) ?? [])
      .map(({ subscriptionId: _s, ...i }) => i)
      .sort((a, b) => b.date.getTime() - a.date.getTime());
  }

  // ── The processor's side (its hosted pages and the tests call these) ──────────────────────────

  checkout(id: string) {
    return this.checkouts.get(id) ?? null;
  }

  portal(id: string) {
    return this.portals.get(id) ?? null;
  }

  /** The subscription of a customer, newest first, for the portal page. */
  subscriptionOfCustomer(customerId: string) {
    return (
      [...this.subscriptions.values()].reverse().find((s) => s.customerId === customerId) ?? null
    );
  }

  /** The owner pressed Pay: the subscription starts (keeping the trial) and its first invoice is paid. */
  async completeCheckout(id: string): Promise<string> {
    const pending = this.checkouts.get(id);
    if (!pending) throw new Error('No such checkout');
    if (pending.done) return pending.input.successUrl;
    pending.done = true;
    const { input } = pending;
    const now = new Date();
    const trial = input.trialEndsAt && input.trialEndsAt > now ? input.trialEndsAt : null;
    // A new plan replaces the customer's live subscription, as a real processor's plan change would.
    const previous = this.subscriptionOfCustomer(pending.customerId);
    if (previous && previous.status !== 'cancelled') previous.status = 'cancelled';
    const sub = {
      id: rid('fsub'),
      customerId: pending.customerId,
      orgId: input.orgId,
      planKey: input.planKey,
      status: trial ? ('trialing' as const) : ('active' as const),
      trialEndsAt: trial,
      currentPeriodEnd: new Date((trial ?? now).getTime() + 30 * DAY_MS),
      cancelAtPeriodEnd: false,
      priceMinor: input.priceMinor,
      quantity: input.quantity,
    };
    this.subscriptions.set(sub.id, sub);
    this.addInvoice(sub, trial ? 0 : sub.priceMinor * sub.quantity, 'paid', now);
    await this.emit('checkout.completed', sub.id);
    await this.emit('invoice.paid', sub.id);
    return input.successUrl;
  }

  /** The card was declined at renewal. */
  async failPayment(subscriptionId: string): Promise<void> {
    const sub = this.mustGet(subscriptionId);
    sub.status = 'past_due';
    sub.trialEndsAt = null;
    this.addInvoice(sub, sub.priceMinor * sub.quantity, 'open', new Date());
    await this.emit('invoice.payment_failed', sub.id);
  }

  /** The owner paid what is owed (a new card in the portal). */
  async payOpenInvoices(subscriptionId: string): Promise<void> {
    const sub = this.mustGet(subscriptionId);
    for (const inv of this.invoices.get(sub.customerId) ?? [])
      if (inv.subscriptionId === sub.id && inv.status === 'open') inv.status = 'paid';
    sub.status = 'active';
    await this.emit('invoice.paid', sub.id);
  }

  async cancel(subscriptionId: string): Promise<void> {
    const sub = this.mustGet(subscriptionId);
    sub.status = 'cancelled';
    await this.emit('customer.subscription.deleted', sub.id);
  }

  /** A signed event as the fake would send it, without changing anything (tests replay and reorder these). */
  signedEvent(type: string, subscriptionId: string, created = new Date()) {
    const body = JSON.stringify({
      id: rid('fevt'),
      type,
      created: Math.floor(created.getTime() / 1000),
      subscription: subscriptionId,
    });
    return {
      body,
      headers: {
        [FAKE_SIGNATURE_HEADER]: signPayload(this.secret, body),
        'content-type': 'application/json',
      },
    };
  }

  private async emit(type: string, subscriptionId: string) {
    const { body, headers } = this.signedEvent(type, subscriptionId);
    await this.deliver(body, headers);
  }

  private mustGet(id: string) {
    const sub = this.subscriptions.get(id);
    if (!sub) throw new Error('No such subscription');
    return sub;
  }

  private addInvoice(
    sub: { id: string; customerId: string; currentPeriodEnd: Date | null },
    amountMinor: number,
    status: ProcessorInvoice['status'],
    date: Date,
  ) {
    const list = this.invoices.get(sub.customerId) ?? [];
    list.push({
      id: rid('fin'),
      subscriptionId: sub.id,
      date: new Date(date.getTime() + list.length), // keep the order of invoices made in the same millisecond
      periodStart: date,
      periodEnd: sub.currentPeriodEnd,
      amountMinor,
      status,
      pdfUrl: null,
    });
    this.invoices.set(sub.customerId, list);
  }
}
