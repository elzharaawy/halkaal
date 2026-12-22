import {
  FEATURE_LABELS,
  formatMinor,
  type Plan,
  type SubscriptionStatus,
  type SubscriptionView,
} from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatTile,
  StatusPill,
  type BadgeTone,
} from '@tably/ui';
import { Check, Info } from 'lucide-react';
import { PageHeader, SettingsTabs } from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-plan';

export const meta: Route.MetaFunction = () => [{ title: 'Plan & billing · Tably HQ' }];

export const handle: PageHandle = { section: 'Settings', title: 'Plan & billing' };

export async function loader({ context }: Route.LoaderArgs) {
  return { subscription: await apiOrThrow<SubscriptionView>(context, '/me/subscription') };
}

const STATUS: Record<SubscriptionStatus, { label: string; tone: BadgeTone }> = {
  trialing: { label: 'Trialing', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Past due', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Price not set" until Tably's operator sets a real price (phase 7 §14.5). */
const priceText = (plan: Plan) =>
  plan.priceIsPlaceholder
    ? 'Price not set'
    : `${formatMinor(plan.priceMinor)} per location / month`;

const EVERY_PLAN = 'POS, kitchen display, menu, reports, finance';

function planSummary(plan: Plan) {
  const limit =
    plan.maxLocations === null ? 'any number of locations' : `up to ${plan.maxLocations} locations`;
  const extras = plan.features.map((f) => FEATURE_LABELS[f].toLowerCase());
  return `${plan.name}: ${[EVERY_PLAN, ...extras].join(', ')}; ${limit}.`;
}

export default function SettingsPlan({ loaderData }: Route.ComponentProps) {
  const { subscription: s } = loaderData;
  const { plan } = s;
  const status = STATUS[s.status];
  const nextCharge = plan.priceIsPlaceholder ? null : plan.priceMinor * s.locationsUsed;
  return (
    <div className="grid gap-3">
      <PageHeader description="Your Tably plan, what it includes and how many locations it covers." />
      <SettingsTabs />

      {s.status === 'trialing' && s.trialEndsAt ? (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-lg bg-info-soft p-2 text-body"
        >
          <Info className="size-2.5 shrink-0 text-info" aria-hidden />
          <p>
            <strong>
              {plan.name} trial: {s.trialDaysLeft === 0 ? 'ended' : `${s.trialDaysLeft} days left`}
            </strong>{' '}
            (ends {longDate(s.trialEndsAt)}). No card is needed until then; add one to keep{' '}
            {plan.name} after the trial.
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
              : `${s.locationsUsed} locations × ${formatMinor(plan.priceMinor)}`
          }
        />
        <StatTile
          label="Status"
          value={<StatusPill tone={status.tone}>{status.label}</StatusPill>}
          detail="Test mode: no real card is charged"
        />
      </div>

      <Card className="max-w-3xl">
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

      <p className="text-body-sm text-muted-foreground">
        Only the owner can change the plan or the card. Card details are typed on the payment
        processor&apos;s page, never in Tably.
      </p>
    </div>
  );
}
