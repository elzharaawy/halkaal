import {
  compareVersions,
  ORDER_MOVES_RELAY_VERSION,
  type Location,
  type RelayLocationStatus,
} from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle, StatusPill } from '@tably/ui';
import { ArrowLeft } from 'lucide-react';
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
  // Nothing said yet counts as old: its tills would not protect anything.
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
  const on = text(await request.formData(), 'on');
  if (on !== 'yes' && on !== 'no') return fail('Something went wrong');
  return send(
    context,
    `/locations/${params.locationId}`,
    { protectWaiterBills: on === 'yes' },
    'PATCH',
  );
}

/** Who may change a bill on a venue's tills (design: hq-protect-bills). */
export default function LocationBills({ loaderData }: Route.ComponentProps) {
  const { location, oldRelay } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const on = location.protectWaiterBills;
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
            Who may change a bill on this venue&rsquo;s tills.
          </p>
        </CardHeader>
        <CardContent className="grid gap-2">
          <div className="flex items-start justify-between gap-2">
            <div className="grid max-w-80 gap-0.5">
              <h3 className="text-body-lg font-semibold">Protect other waiters&rsquo; bills</h3>
              <p className="text-body text-muted-foreground">
                On: changing or taking payment for another waiter&rsquo;s bill needs the permission
                &ldquo;Change another waiter&rsquo;s bill&rdquo; or a manager&rsquo;s PIN. Everybody
                can always look at a bill and print it.
              </p>
            </div>
            <StatusPill tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</StatusPill>
          </div>
          <fetcher.Form method="post">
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
        </CardContent>
      </Card>
      {oldRelay ? (
        <p role="status" className="rounded-md bg-warning-soft px-2 py-1 text-body">
          This venue&rsquo;s Relay is {oldRelay}. Its tills protect bills from Relay{' '}
          {ORDER_MOVES_RELAY_VERSION}.{' '}
          <Link to="/devices/updates" className="text-primary underline-offset-2 hover:underline">
            Relay updates
          </Link>
        </p>
      ) : null}
    </div>
  );
}
