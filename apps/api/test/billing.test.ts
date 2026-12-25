import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeProcessor } from '../src/billing/fake';
import { signPayload } from '../src/billing/signature';
import { createDb } from '../src/db';
import {
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

// Phase 7 slice 2: paying Tably. Everything runs against the fake processor: the same interface as Stripe, its own
// hosted pages and signed webhooks. A subscription only changes through webhooks, read back from the processor, so
// replays and late events cannot move it backwards; an unpaid subscription makes HQ read-only after 14 days, except
// for paying the bill, exporting data and clocking in and out.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let fake: FakeProcessor;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
  fake = ctx.services.processor as FakeProcessor;
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

const org = ORG_A.ids.org;
const biz = ORG_A.ids.business;
type Method = 'GET' | 'POST';
const api = (method: Method, url: string, token = owner, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const subscription = async () => (await api('GET', '/me/subscription')).json();
const row = async () =>
  (
    await owners.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.orgId, org))
  )[0]!;
const webhook = (body: string, headers: Record<string, string>) =>
  ctx.app.inject({ method: 'POST', url: '/api/v1/billing/webhook', payload: body, headers });
const checkoutId = (url: string) => url.split('/').pop()!;

async function subscribe(planKey: 'core' | 'pro' = 'pro') {
  const res = await api('POST', '/billing/checkout', owner, { planKey });
  expect(res.statusCode, res.body).toBe(200);
  await fake.completeCheckout(checkoutId(res.json().url));
  return (await row()).processorSubscriptionId!;
}

describe('checkout, webhooks and invoices', () => {
  it('only owners start a checkout; paying keeps the trial and the processor ids', async () => {
    const managerPin = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
      })
    ).json().accessToken;
    expect(
      (await api('POST', '/billing/checkout', managerPin, { planKey: 'pro' })).statusCode,
    ).toBe(403);
    expect((await api('POST', '/billing/portal')).json().error.code).toBe('NO_BILLING_ACCOUNT');

    const res = await api('POST', '/billing/checkout', owner, { planKey: 'pro' });
    const { url } = res.json();
    expect(url).toMatch(/\/api\/v1\/fake-processor\/checkout\/fcs_/);
    const page = await ctx.app.inject({ method: 'GET', url: new URL(url).pathname });
    expect(page.body).toContain('Test mode');
    expect(page.body).toContain('1 location × $999.99');
    // Nothing changes until the processor says so.
    expect((await subscription()).status).toBe('trialing');
    expect((await row()).processorSubscriptionId).toBeNull();

    const pay = await ctx.app.inject({ method: 'POST', url: `${new URL(url).pathname}/pay` });
    expect(pay.statusCode).toBe(303);
    expect(pay.headers.location).toMatch(/\/settings\/plan\?checkout=done$/);
    const r = await row();
    expect(r).toMatchObject({ status: 'trialing', processor: 'fake', planKey: 'pro' });
    expect(r.processorCustomerId).toMatch(/^fcus_/);
    expect(r.processorSubscriptionId).toMatch(/^fsub_/);
    expect((await subscription()).hasBillingAccount).toBe(true);

    const invoices = (await api('GET', '/billing/invoices')).json().invoices;
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ amountMinor: 0, status: 'paid' });
    expect((await api('POST', '/billing/portal')).json().url).toMatch(
      /fake-processor\/portal\/fps_/,
    );
  });

  it('lists one $0.00 invoice for a trial, however often a plan was chosen in it', async () => {
    await subscribe('pro');
    await subscribe('core');
    const { invoices } = (await api('GET', '/billing/invoices')).json();
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ amountMinor: 0, status: 'paid' });
  });

  it('refuses unsigned, wrongly signed and stale webhooks; a replay applies once', async () => {
    const subId = await subscribe();
    const { body, headers } = fake.signedEvent('invoice.paid', subId);
    expect((await webhook(body, { 'content-type': 'application/json' })).json().error.code).toBe(
      'INVALID_SIGNATURE',
    );
    const forged = { ...headers, 'tably-fake-signature': signPayload('not-the-secret', body) };
    expect((await webhook(body, forged)).statusCode).toBe(400);
    const old = signPayload(
      'fake-processor-webhook-secret',
      body,
      new Date(Date.now() - 10 * 60_000),
    );
    expect((await webhook(body, { ...headers, 'tably-fake-signature': old })).statusCode).toBe(400);

    expect((await webhook(body, headers)).json().outcome).toBe('unchanged');
    expect((await webhook(body, headers)).json().outcome).toBe('duplicate');
    const recorded = await owners.db
      .select()
      .from(schema.processorEvents)
      .where(eq(schema.processorEvents.eventId, JSON.parse(body).id));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ orgId: org, outcome: 'unchanged', processor: 'fake' });
  });

  it('a failed payment makes it past due and tells the owner; a late event cannot undo it', async () => {
    const send = vi.spyOn(ctx.services.mailer, 'send');
    const subId = await subscribe();
    const stale = fake.signedEvent('invoice.paid', subId, new Date(Date.now() - 60_000));
    await fake.failPayment(subId);
    expect(await row()).toMatchObject({ status: 'past_due' });
    expect((await row()).pastDueSince).not.toBeNull();
    expect((await subscription()).access).toBe('grace');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({
      to: ORG_A.ownerEmail,
      subject: 'Your Tably payment did not go through',
    });

    // An earlier "paid" event arriving late: the subscription is read back, so it stays past due.
    expect((await webhook(stale.body, stale.headers)).json().outcome).toBe('unchanged');
    expect((await row()).status).toBe('past_due');

    await fake.payOpenInvoices(subId);
    expect(await row()).toMatchObject({ status: 'active', pastDueSince: null });
    expect((await subscription()).access).toBe('full');
    expect(send).toHaveBeenCalledTimes(1);
    send.mockRestore();
  });

  it('changing plan replaces the subscription; the old one ending does not cancel the organisation', async () => {
    const first = await subscribe('pro');
    await owners.db
      .update(schema.subscriptions)
      .set({ status: 'active', trialEndsAt: null })
      .where(eq(schema.subscriptions.orgId, org));
    const second = await subscribe('core');
    expect(second).not.toBe(first);
    expect(await row()).toMatchObject({ planKey: 'core', processorSubscriptionId: second });
    const old = fake.signedEvent('customer.subscription.deleted', first);
    expect((await webhook(old.body, old.headers)).json().outcome).toBe('superseded');
    expect((await row()).status).not.toBe('cancelled');

    const send = vi.spyOn(ctx.services.mailer, 'send');
    await fake.cancel(second);
    expect((await row()).status).toBe('cancelled');
    expect((await subscription()).access).toBe('read_only');
    expect(send.mock.calls[0]![0].subject).toBe('Your Tably subscription has ended');
    send.mockRestore();
  });
});

describe('read-only HQ', () => {
  it('after 14 days past due HQ refuses changes, but paying, exporting and clocking stay open', async () => {
    const setPastDue = (days: number) =>
      owners.db
        .update(schema.subscriptions)
        .set({
          status: 'past_due',
          trialEndsAt: null,
          pastDueSince: new Date(Date.now() - days * 86_400_000),
        })
        .where(eq(schema.subscriptions.orgId, org));
    const newVenue = () =>
      api('POST', '/locations', owner, {
        businessId: biz,
        name: 'Read-only venue',
        timezone: 'America/New_York',
      });

    await setPastDue(10);
    expect((await newVenue()).statusCode).toBe(201);

    await setPastDue(15);
    const refused = await newVenue();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'READ_ONLY' });
    expect(refused.json().error.message).toMatch(/read-only until the subscription is paid/);
    // Reading and exporting stay open.
    expect((await api('GET', '/locations')).statusCode).toBe(200);
    expect((await api('GET', `/businesses/${biz}/accounts`)).statusCode).toBe(200);
    // Paying stays open.
    expect((await api('POST', '/billing/checkout', owner, { planKey: 'pro' })).statusCode).toBe(
      200,
    );
    // Staff clock in and out on the terminal.
    const staff = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      })
    ).json().accessToken;
    const terminal = (url: string, payload?: unknown) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/v1${url}`,
        headers: { ...bearer(staff), 'x-device-token': ORG_A.deviceToken },
        payload: payload as never,
      });
    expect((await terminal('/terminal/clock-in', { jobRoleId: null })).statusCode).toBe(201);
    expect((await terminal('/terminal/clock-out')).statusCode).toBe(200);
    // Signing in and out are never read-only (this one fails for want of a refresh token, not for billing).
    expect((await api('POST', '/auth/logout')).statusCode).not.toBe(409);
  });
});
