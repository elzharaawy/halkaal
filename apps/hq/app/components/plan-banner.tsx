import { FEATURE_LABELS, type SubscriptionView } from '@tably/domain';
import { Button } from '@tably/ui';
import { Lock } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { featureOf } from '../lib/nav';

/**
 * On pages outside the plan that still hold records from before (a downgrade): they stay open to view and export, and
 * the API refuses changes. Without records there is the upgrade page instead (`RouteError`).
 */
export function PlanBanner({
  subscription: s,
}: {
  subscription: Pick<SubscriptionView, 'plan' | 'keptFeatures'>;
}) {
  const feature = featureOf(useLocation().pathname);
  if (!feature || !s.keptFeatures.includes(feature)) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted p-2"
    >
      <div className="flex min-w-32 flex-1 items-start gap-1.5 text-body">
        <Lock className="mt-0.5 size-2.5 shrink-0 text-muted-foreground" aria-hidden />
        <p>
          <strong>
            {FEATURE_LABELS[feature]} is not in the {s.plan.name} plan.
          </strong>{' '}
          {feature === 'storefront'
            ? 'Guests cannot order online now. You can view everything here, answer orders already placed and unpublish the page.'
            : feature === 'payroll'
              ? 'You can view and export pay runs, and finish or reverse one already made; a new one needs a plan that includes it.'
              : feature === 'inventory'
                ? 'You can view and export what is here, and record payments on supplier bills you already have. Anything else needs a plan that includes it.'
                : 'You can view and export what is here; changing it needs a plan that includes it.'}
        </p>
      </div>
      <Button asChild variant="outline">
        <Link to="/settings/plan">See plans</Link>
      </Button>
    </div>
  );
}
