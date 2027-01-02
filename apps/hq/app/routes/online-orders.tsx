import {
  formatMinor,
  onlineStatusLabel,
  ONLINE_PAUSE_CHOICES,
  phoneLabel,
  type Location,
  type OnlineOrder,
  type OnlineOrdersList,
} from '@tably/domain';
import {
  Button,
  Card,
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
  type BadgeTone,
} from '@tably/ui';
import { OrderLink } from '../components/order-panel';
import { useEffect } from 'react';
import { useFetcher, useRevalidator } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/online-orders';

export const meta: Route.MetaFunction = () => [{ title: 'Online orders · Tably HQ' }];

export const handle: PageHandle = { section: 'Operations', title: 'Online orders' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const venues = locations.filter((l) => l.kind === 'venue');
  const location = venues.find((l) => l.id === saved) ?? venues[0];
  if (!location) throw new Response('Add a location first', { status: 404 });
  const list = await apiOrThrow<OnlineOrdersList>(
    context,
    `/locations/${location.id}/online-orders`,
  );
  return {
    list,
    location: { id: location.id, name: location.name, timezone: location.timezone },
    now: Date.now(),
  };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  const id = text(form, 'id');
  if (intent === 'pause') {
    const minutes = Number(text(form, 'minutes'));
    if (!ID.test(id) || (minutes !== 0 && !ONLINE_PAUSE_CHOICES.some((m) => m === minutes)))
      return fail('Choose how long to pause for');
    return send(context, `/locations/${id}/online-pause`, { minutes });
  }
  if (!ID.test(id)) return fail('Something went wrong');
  if (intent === 'accept') return send(context, `/online-orders/${id}/accept`);
  if (intent === 'reject') {
    const reason = text(form, 'reason');
    if (!reason) return fail('Say why, so the guest knows');
    return send(context, `/online-orders/${id}/reject`, { reason });
  }
  return fail('Something went wrong');
}

const TONE: Record<string, BadgeTone> = {
  Waiting: 'warning',
  Accepted: 'info',
  Paid: 'success',
  Rejected: 'danger',
  Expired: 'neutral',
};

function clock(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

const items = (o: OnlineOrder) =>
  o.lines.map((l) => (l.quantity > 1 ? `${l.name} ×${l.quantity}` : l.name)).join(', ');

/** Online orders, pay at pickup (design `online-orders`): accept or reject what is waiting, pause new ones. */
export default function OnlineOrdersPage({ loaderData }: Route.ComponentProps) {
  const { list, location, now } = loaderData;
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const timer = window.setInterval(() => void revalidate(), 15_000);
    return () => window.clearInterval(timer);
  }, [revalidate]);
  const tz = location.timezone;
  const waiting = list.orders.filter((o) => o.status === 'pending');
  const accepted = list.orders.filter((o) => o.status === 'accepted');
  const toCollect = accepted.filter((o) => !o.paid);
  const soonest = waiting.reduce<string | null>(
    (min, o) => (min === null || o.expiresAt < min ? o.expiresAt : min),
    null,
  );
  const nextPickup = toCollect
    .map((o) => o.pickupAt)
    .sort()
    .at(0);
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`Orders from ${location.name}'s storefront in the last 24 hours. Guests pay when they collect.`}
        actions={<PauseControl list={list} locationId={location.id} timeZone={tz} />}
      />
      {!list.storefront ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1 text-body text-info">
          This location's storefront is not published, so no new online orders arrive.
        </p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-4">
        <StatTile
          label="Waiting"
          value={String(waiting.length)}
          detail={
            soonest
              ? `First expires in ${Math.max(0, Math.ceil((Date.parse(soonest) - now) / 60_000))} min`
              : 'Nothing to confirm'
          }
        />
        <StatTile
          label="To collect"
          value={String(toCollect.length)}
          detail={nextPickup ? `Next pickup ${clock(nextPickup, tz)}` : 'None'}
        />
        <StatTile
          label="Accepted"
          value={`${accepted.length} orders`}
          detail={`${formatMinor(accepted.reduce((s, o) => s + o.totalMinor, 0))} with tax`}
        />
        <StatTile
          label="Rejected or expired"
          value={String(
            list.orders.filter((o) => o.status === 'rejected' || o.status === 'expired').length,
          )}
          detail="Nothing posted for these"
        />
      </div>
      <Card className="overflow-hidden">
        <Table aria-label="Online orders">
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Guest</TableHead>
              <TableHead>Pickup</TableHead>
              <TableHead>Items</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground">
                  No online orders in the last 24 hours.
                </TableCell>
              </TableRow>
            ) : (
              list.orders.map((o) => <OrderRow key={o.id} order={o} timeZone={tz} />)
            )}
          </TableBody>
        </Table>
      </Card>
      <p className="text-body-sm text-muted-foreground">
        An order reaches the kitchen only once someone accepts it; one nobody accepts in 10 minutes
        expires. Take the payment at the till when the guest collects: the sale is posted then.
      </p>
    </div>
  );
}

function OrderRow({ order: o, timeZone }: { order: OnlineOrder; timeZone: string }) {
  const accept = useFetcher<typeof action>();
  const label = onlineStatusLabel(o);
  return (
    <TableRow data-testid="online-order">
      <TableCell className="tabular-nums">
        {o.number ? <OrderLink id={o.orderId}>#{o.number}</OrderLink> : '—'}
      </TableCell>
      <TableCell>
        <span className="block">{o.guestName}</span>
        <span className="text-body-sm text-muted-foreground">{phoneLabel(o.guestPhone)}</span>
      </TableCell>
      <TableCell className="tabular-nums">{clock(o.pickupAt, timeZone)}</TableCell>
      <TableCell>
        <span className="block">{items(o)}</span>
        {o.note ? <span className="text-body-sm text-muted-foreground">“{o.note}”</span> : null}
        {o.rejectReason ? (
          <span className="text-body-sm text-muted-foreground">Rejected: {o.rejectReason}</span>
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">{formatMinor(o.totalMinor)}</TableCell>
      <TableCell>
        <StatusPill tone={TONE[label] ?? 'neutral'}>{label}</StatusPill>
      </TableCell>
      <TableCell className="text-right">
        {o.status === 'pending' ? (
          <div className="flex justify-end gap-1">
            <RejectDialog order={o} />
            <accept.Form method="post">
              <input type="hidden" name="intent" value="accept" />
              <input type="hidden" name="id" value={o.id} />
              <Button
                type="submit"
                size="sm"
                disabled={accept.state !== 'idle'}
                aria-label={`Accept ${o.guestName}'s order`}
              >
                Accept
              </Button>
            </accept.Form>
          </div>
        ) : null}
        {accept.data && !accept.data.ok ? <FormError message={accept.data.error} /> : null}
      </TableCell>
    </TableRow>
  );
}

function RejectDialog({ order }: { order: OnlineOrder }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Reject ${order.guestName}'s order`}
        >
          Reject
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Reject ${order.guestName}'s order`}
        description="The guest sees your reason on their order page."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="reject" />
          <input type="hidden" name="id" value={order.id} />
          <Field htmlFor={`reason-${order.id}`} label="Reason">
            <input
              id={`reason-${order.id}`}
              name="reason"
              required
              maxLength={200}
              placeholder="Kitchen closing early tonight"
              className="h-4.5 rounded-md border border-border bg-surface px-1.5 text-body"
            />
          </Field>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Keep it
              </Button>
            </ModalClose>
            <Button type="submit" variant="destructive" disabled={fetcher.state !== 'idle'}>
              Reject order
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function PauseControl({
  list,
  locationId,
  timeZone,
}: {
  list: OnlineOrdersList;
  locationId: string;
  timeZone: string;
}) {
  const fetcher = useFetcher<typeof action>();
  if (!list.storefront) return null;
  return (
    <fetcher.Form method="post" className="flex items-center gap-1">
      <input type="hidden" name="intent" value="pause" />
      <input type="hidden" name="id" value={locationId} />
      {list.pausedUntil ? (
        <>
          <StatusPill tone="warning">Paused until {clock(list.pausedUntil, timeZone)}</StatusPill>
          <input type="hidden" name="minutes" value="0" />
          <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
            Take online orders again
          </Button>
        </>
      ) : (
        <>
          <label htmlFor="pause-minutes" className="sr-only">
            Pause for
          </label>
          <select
            id="pause-minutes"
            name="minutes"
            defaultValue="15"
            className="h-4.5 rounded-md border border-border bg-surface px-1 text-body"
          >
            {ONLINE_PAUSE_CHOICES.map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
          <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
            Pause online orders
          </Button>
        </>
      )}
      {fetcher.data && !fetcher.data.ok ? <FormError message={fetcher.data.error} /> : null}
    </fetcher.Form>
  );
}
