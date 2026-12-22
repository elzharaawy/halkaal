import {
  FEATURE_LABELS,
  formatMinor,
  type BillingInvoice,
  type Plan,
  type SubscriptionStatus,
  type SubscriptionView,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  type BadgeTone,
} from '@tably/ui';
import { Check, Info } from 'lucide-react';
import { useState } from 'react';
import { Form, redirect, useNavigation } from 'react-router';
import { FormError, PageHeader, SettingsTabs, usePermissions } from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-plan';

export const meta: Route.MetaFunction = () => [{ title: 'Plan & billing · Tably HQ' }];

export const handle: PageHandle = { section: 'Settings', title: 'Plan & billing' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [subscription, invoices] = await Promise.all([
    apiOrThrow<SubscriptionView>(context, '/me/subscription'),
    // Owners only (`billing:manage`); everyone else simply sees no invoices.
    api<{ invoices: BillingInvoice[] }>(context, '/billing/invoices'),
  ]);
  return {
    subscription,
    invoices: invoices.ok ? invoices.data.invoices : null,
    checkoutDone: new URL(request.url).searchParams.get('checkout') === 'done',
  };
}

/** Both buttons leave HQ for the payment processor's own page (card details are never typed in Tably). */
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = String(form.get('intent'));
  const result =
    intent === 'checkout'
      ? await api<{ url: string }>(context, '/billing/checkout', {
          method: 'POST',
          body: { planKey: String(form.get('planKey')) },
        })
      : await api<{ url: string }>(context, '/billing/portal', { method: 'POST' });
  if (result.ok) return redirect(result.data.url);
  return { ok: false as const, error: result.error?.message ?? 'Something went wrong' };
}

const STATUS: Record<SubscriptionStatus, { label: string; tone: BadgeTone }> = {
  trialing: { label: 'Trialing', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Past due', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};

const INVOICE_TONE: Record<BillingInvoice['status'], BadgeTone> = {
  paid: 'success',
  open: 'warning',
  draft: 'neutral',
  void: 'neutral',
  uncollectible: 'danger',
};

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** "Price not set" until Tably's operator sets a real price (phase 7 §14.5). */
const priceText = (plan: Plan) =>
  plan.priceIsPlaceholder
    ? 'Price not set'
    : `${formatMinor(plan.priceMinor)} per location / month`;

const EVERY_PLAN = 'POS, kitchen display, menu, reports, finance';

const limitText = (plan: Plan) =>
  plan.maxLocations === null ? 'any number of locations' : `up to ${plan.maxLocations} locations`;

function planSummary(plan: Plan) {
  const extras = plan.features.map((f) => FEATURE_LABELS[f].toLowerCase());
  return `${plan.name}: ${[EVERY_PLAN, ...extras].join(', ')}; ${limitText(plan)}.`;
}

function ChangePlan({ plans, current }: { plans: Plan[]; current: Plan }) {
  const [planKey, setPlanKey] = useState(current.key);
  const busy = useNavigation().state !== 'idle';
  return (
    <Modal>
      <ModalTrigger asChild>
        <Button>Change plan</Button>
      </ModalTrigger>
      <ModalContent
        title="Change plan"
        description="Prices are per location per month. Card details are taken on the payment processor's page."
        className="max-w-80"
      >
        <Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="checkout" />
          <fieldset className="grid gap-1.5 sm:grid-cols-2">
            <legend className="sr-only">Plan</legend>
            {plans.map((p) => (
              <label
                key={p.key}
                className={cn(
                  'grid cursor-pointer gap-0.5 rounded-lg border p-2',
                  planKey === p.key && 'border-2 border-primary',
                )}
              >
                <input
                  type="radio"
                  name="planKey"
                  value={p.key}
                  checked={planKey === p.key}
                  onChange={() => setPlanKey(p.key)}
                  className="sr-only"
                />
                <span className="text-body-lg font-semibold">{p.name}</span>
                <span className="text-amount font-semibold">
                  {p.priceIsPlaceholder ? 'Price not set' : formatMinor(p.priceMinor)}
                </span>
                <span className="text-body-sm text-muted-foreground">
                  {p.description} · {limitText(p)}
                </span>
              </label>
            ))}
          </fieldset>
          {plans.some((p) => p.priceIsPlaceholder) ? (
            <p className="text-body-sm text-muted-foreground">
              Prices are not set yet: Tably sets the real prices before billing goes live. Test
              mode: no real card is charged.
            </p>
          ) : null}
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={busy}>
              {busy ? 'Opening…' : 'Continue to payment'}
            </Button>
          </ModalFooter>
        </Form>
      </ModalContent>
    </Modal>
  );
}

export default function SettingsPlan({ loaderData, actionData }: Route.ComponentProps) {
  const { subscription: s, invoices, checkoutDone } = loaderData;
  const { plan } = s;
  const status = STATUS[s.status];
  const canManage = usePermissions().includes('billing:manage');
  const busy = useNavigation().state !== 'idle';
  const nextCharge = plan.priceIsPlaceholder ? null : plan.priceMinor * s.locationsUsed;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Your Tably plan, what it includes and how many locations it covers."
        actions={
          // With no payment processor (plan §0) there is nothing to pay or change here: see "Paying for Tably".
          canManage && s.processor ? (
            <>
              {s.hasBillingAccount ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="portal" />
                  <Button type="submit" variant="outline" disabled={busy}>
                    Manage payment card
                  </Button>
                </Form>
              ) : null}
              <ChangePlan plans={s.plans} current={plan} />
            </>
          ) : null
        }
      />
      <SettingsTabs />
      {actionData && !actionData.ok ? <FormError message={actionData.error} /> : null}

      {!s.processor ? <PayByContact view={s} /> : null}

      {checkoutDone ? (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-lg bg-success-soft p-2 text-body"
        >
          <Check className="size-2.5 shrink-0 text-success" aria-hidden />
          <p>
            Thank you. The payment processor confirms the plan in a moment, and this page shows it
            once it does.
          </p>
        </div>
      ) : s.status === 'trialing' && s.trialEndsAt ? (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-lg bg-info-soft p-2 text-body"
        >
          <Info className="size-2.5 shrink-0 text-info" aria-hidden />
          <p>
            <strong>
              {plan.name} trial: {s.trialDaysLeft === 0 ? 'ended' : `${s.trialDaysLeft} days left`}
            </strong>{' '}
            (ends {longDate(s.trialEndsAt)}). No card is needed until then;{' '}
            {s.processor ? 'add one' : 'contact Tably'} to keep {plan.name} after the trial.
          </p>
        </div>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Plan"
          value={plan.name}
          detail={
            s.status === 'trialing' && s.trialEndsAt
              ? `Trial until ${longDate(s.trialEndsAt)}`
              : s.manual && s.currentPeriodEnd && s.status === 'active'
                ? `Paid until ${longDate(s.currentPeriodEnd)}`
                : s.cancelAtPeriodEnd && s.currentPeriodEnd
                  ? `Ends ${longDate(s.currentPeriodEnd)}`
                  : priceText(plan)
          }
        />
        <StatTile
          label="Locations"
          value={
            s.locationLimit === null
              ? String(s.locationsUsed)
              : `${s.locationsUsed} of ${s.locationLimit}`
          }
          detail={
            plan.maxLocations === null
              ? `${plan.name} has no limit`
              : s.locationLimit === plan.maxLocations
                ? `${plan.name} allows ${plan.maxLocations}`
                : `Set for you by Tably (${plan.name} allows ${plan.maxLocations})`
          }
        />
        <StatTile
          label="Next charge"
          value={nextCharge === null ? 'Price not set' : formatMinor(nextCharge)}
          detail={
            nextCharge === null
              ? 'Tably sets the price before billing starts'
              : `${s.locationsUsed} locations × ${formatMinor(plan.priceMinor)}${
                  s.currentPeriodEnd ? ` · ${shortDate(s.currentPeriodEnd)}` : ''
                }`
          }
        />
        <StatTile
          label="Status"
          value={<StatusPill tone={status.tone}>{status.label}</StatusPill>}
          detail={s.testMode ? 'Test mode: no real card is charged' : undefined}
        />
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {invoices && s.processor ? (
          <Card>
            <CardHeader>
              <CardTitle>Invoices</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              {invoices.length === 0 ? (
                <p className="text-body text-muted-foreground">No invoices yet.</p>
              ) : (
                <Table aria-label="Invoices">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Period</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>
                        <span className="sr-only">PDF</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map((i) => (
                      <TableRow key={i.id}>
                        <TableCell>{longDate(i.date)}</TableCell>
                        <TableCell>
                          {i.periodStart && i.periodEnd
                            ? `${shortDate(i.periodStart)} – ${shortDate(i.periodEnd)}`
                            : '–'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMinor(i.amountMinor)}
                        </TableCell>
                        <TableCell>
                          <StatusPill tone={INVOICE_TONE[i.status]}>
                            {i.status.charAt(0).toUpperCase() + i.status.slice(1)}
                          </StatusPill>
                        </TableCell>
                        <TableCell className="text-right">
                          {i.pdfUrl ? (
                            <a
                              href={i.pdfUrl}
                              className="text-primary underline"
                              target="_blank"
                              rel="noreferrer"
                            >
                              PDF
                            </a>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <p className="text-body-sm text-muted-foreground">
                Invoices come from the payment processor. Enter them as a bill for an expense-only
                supplier if you want them in your books.
              </p>
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>What {plan.name} includes</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            <ul className="grid gap-1">
              {[EVERY_PLAN, ...plan.features.map((f) => FEATURE_LABELS[f])].map((line) => (
                <li key={line} className="flex items-center gap-1 text-body">
                  <Check className="size-2 shrink-0 text-success" aria-hidden />
                  {line}
                </li>
              ))}
            </ul>
            <div className="grid gap-0.5 border-t pt-1.5 text-body-sm text-muted-foreground">
              {s.plans
                .filter((p) => p.key !== plan.key)
                .map((p) => (
                  <p key={p.key}>
                    {planSummary(p)} {priceText(p)}.
                  </p>
                ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {s.processor ? (
        <p className="text-body-sm text-muted-foreground">
          Only the owner can change the plan or the card. Card details are typed on the payment
          processor&apos;s page, never in Tably.
        </p>
      ) : null}
    </div>
  );
}

/** No payment processor (plan §0): Tably keeps plans by hand, so the owner contacts Tably to pay or change plan. */
export function PayByContact({ view: s }: { view: SubscriptionView }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Paying for Tably</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1 text-body">
        <p>
          Tably does not take card payments here yet. To pay your bill, change your plan or cancel,
          contact us:{' '}
          <strong data-testid="billing-contact">{s.billingContact ?? 'Tably support'}</strong>.
        </p>
        {s.manual && s.currentPeriodEnd ? (
          <p className="text-muted-foreground">
            Your plan is paid until {longDate(s.currentPeriodEnd)}.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
