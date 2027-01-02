import { FEATURE_LABELS, type SubscriptionView } from '@tably/domain';
import { Button, Card } from '@tably/ui';
import { Check, Lock } from 'lucide-react';
import { isRouteErrorResponse, Link, useLocation, useRouteLoaderData } from 'react-router';
import { featureOf } from '../lib/nav';
import { usePermissions } from './bits';

/** What a page shows when it was refused or failed; the API's `NOT_IN_PLAN` becomes the upgrade page. */
export function RouteError({ error }: { error: unknown }) {
  const known = isRouteErrorResponse(error);
  if (known && error.statusText === 'NOT_IN_PLAN') return <Upgrade reason={String(error.data)} />;
  const status = known ? error.status : 500;
  return (
    <div className="mx-auto max-w-80 p-4">
      <h2 className="text-title font-semibold">
        {status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Something went wrong'}
      </h2>
      <p className="mt-1 text-muted-foreground">
        {known ? String(error.data || error.statusText) : 'Please try again.'}
      </p>
      <Button asChild className="mt-2">
        <a href="/">Back to overview</a>
      </Button>
    </div>
  );
}

/** A page outside the plan, for an organisation with nothing there to look at. */
function Upgrade({ reason }: { reason: string }) {
  const layout = useRouteLoaderData<{ subscription: SubscriptionView | null }>('routes/app-layout');
  const canPay = usePermissions().includes('billing:manage');
  const feature = featureOf(useLocation().pathname);
  const plan = layout?.subscription?.plans.find((p) => feature && p.features.includes(feature));
  return (
    <Card className="mx-auto grid w-full max-w-80 justify-items-start gap-2 p-4">
      <span className="grid size-6 place-items-center rounded-md bg-primary-soft text-primary">
        <Lock className="size-3" aria-hidden />
      </span>
      <div className="grid gap-1">
        <h2 className="text-title font-semibold">{reason}</h2>
        <p className="text-muted-foreground">
          {plan ? `The ${plan.name} plan adds:` : 'Another plan includes it.'}
        </p>
      </div>
      {plan ? (
        <ul className="grid gap-1">
          {plan.features.map((f) => (
            <li key={f} className="flex items-center gap-1">
              <Check className="size-2 shrink-0 text-success" aria-hidden /> {FEATURE_LABELS[f]}
            </li>
          ))}
        </ul>
      ) : null}
      {canPay ? (
        <Button asChild>
          <Link to="/settings/plan">See plans</Link>
        </Button>
      ) : (
        <p className="text-muted-foreground">Only the owner can change the plan.</p>
      )}
    </Card>
  );
}
