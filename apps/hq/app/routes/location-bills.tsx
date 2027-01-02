import {
  CASH_CONTROL_RELAY_VERSION,
  compareVersions,
  ORDER_MOVES_RELAY_VERSION,
  type Location,
  type RelayLocationStatus,
} from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle, StatusPill } from '@tably/ui';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { data, Link, useFetcher } from 'react-router';
import { fail, FormError, type ActionResult } from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/location-bills';

export const meta: Route.MetaFunction = () => [{ title: 'Waiters’ bills · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Settings · Locations',
  title: 'Waiters’ bills',
  titleFrom: (d) => {
    const l = (d as { location?: Location } | undefined)?.location;
    return l ? `Waiters’ bills: ${l.name}` : null;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  const [{ locations }, relays] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    api<{ relays: RelayLocationStatus[] }>(context, '/relays/status'),
  ]);
  const location = locations.find((l) => l.id === params.locationId && l.kind === 'venue');
  if (!location) throw data(null, { status: 404 });
  const relay = relays.ok
    ? relays.data.relays.find((r) => r.locationId === params.locationId)
    : undefined;
  // Nothing said yet counts as old: its tills would do neither.
  const oldRelay =
    relay && (!relay.version || compareVersions(relay.version, ORDER_MOVES_RELAY_VERSION) < 0)
      ? (relay.version ?? 'an unknown version')
      : null;
  return { location, oldRelay };
}

export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const [setting, on] = [text(form, 'setting'), text(form, 'on')];
  if ((on !== 'yes' && on !== 'no') || (setting !== 'protect' && setting !== 'check'))
    return fail('Something went wrong');
  return send(
    context,
    `/locations/${params.locationId}`,
    setting === 'protect' ? { protectWaiterBills: on === 'yes' } : { checkPayments: on === 'yes' },
    'PATCH',
  );
}

/** One thing a venue turns on or off. */
function Setting({
  name,
  title,
  on,
  children,
}: {
  name: 'protect' | 'check';
  title: string;
  on: boolean;
  children: ReactNode;
}) {
  const fetcher = useFetcher<typeof action>();
  return (
    <div role="group" aria-label={title} className="grid gap-1.5 py-2 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-2">
        <div className="grid max-w-80 gap-0.5">
          <h3 className="text-body-lg font-semibold">{title}</h3>
          <p className="text-body text-muted-foreground">{children}</p>
        </div>
        <StatusPill tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</StatusPill>
      </div>
      <fetcher.Form method="post">
        <input type="hidden" name="setting" value={name} />
        <input type="hidden" name="on" value={on ? 'no' : 'yes'} />
        <Button
          type="submit"
          variant={on ? 'outline' : 'primary'}
          disabled={fetcher.state !== 'idle'}
        >
          {on ? 'Turn off' : 'Turn on'}
        </Button>
      </fetcher.Form>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
    </div>
  );
}

/** What waiters may do with bills and payments on a venue's tills (design: hq-protect-bills). */
export default function LocationBills({ loaderData }: Route.ComponentProps) {
  const { location, oldRelay } = loaderData;
  return (
    <div className="grid max-w-120 gap-2">
      <Button asChild variant="ghost" size="sm" className="justify-self-start">
        <Link to="/locations">
          <ArrowLeft aria-hidden /> Locations
        </Link>
      </Button>
      <Card role="region" aria-label="Waiters’ bills">
        <CardHeader>
          <CardTitle>Waiters&rsquo; bills</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            Who may change a bill on this venue&rsquo;s tills, and who looks at the payments.
          </p>
        </CardHeader>
        <CardContent className="divide-y">
          <Setting
            name="protect"
            title="Protect other waiters’ bills"
            on={location.protectWaiterBills}
          >
            On: changing or taking payment for another waiter&rsquo;s bill needs the permission
            &ldquo;Change another waiter&rsquo;s bill&rdquo; or a manager&rsquo;s PIN. Everybody can
            always look at a bill and print it.
          </Setting>
          <Setting name="check" title="Check payments waiters take" on={location.checkPayments}>
            On: a payment taken by somebody without the permission &ldquo;Confirm a payment a waiter
            took&rdquo; shows as &ldquo;To check&rdquo; until somebody who has it confirms it or
            reports a problem, on the till. It is a check only: the payment, the bill and the books
            stay as they are.
          </Setting>
        </CardContent>
      </Card>
      {oldRelay ? (
        <p role="status" className="rounded-md bg-warning-soft px-2 py-1 text-body">
          This venue&rsquo;s Relay is {oldRelay}. Its tills protect bills from Relay{' '}
          {ORDER_MOVES_RELAY_VERSION} and check payments from {CASH_CONTROL_RELAY_VERSION}.{' '}
          <Link to="/devices/updates" className="text-primary underline-offset-2 hover:underline">
            Relay updates
          </Link>
        </p>
      ) : null}
    </div>
  );
}
