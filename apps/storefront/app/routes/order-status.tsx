import {
  formatMinor,
  GUEST_PRIVACY_NOTICE,
  minuteLabel,
  type PublicOnlineOrder,
} from '@tably/domain';
import { Card, CardContent } from '@tably/ui';
import { Check, Clock, X } from 'lucide-react';
import { useEffect } from 'react';
import { data, Link, useRevalidator } from 'react-router';
import { publicApi } from '../lib/api.server';
import { localNow } from '../lib/hours';
import type { Route } from './+types/order-status';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** The guest's order (design `store-status`), from its secret address. Never cached, never indexed. */
export async function loader({ params }: Route.LoaderArgs) {
  const res = await publicApi<PublicOnlineOrder>(
    `/online-orders/${encodeURIComponent(params.token)}`,
  );
  if (!res.data || res.data.storefront.slug !== params.slug)
    throw data('No such order', { status: 404, headers: NO_STORE });
  return data({ order: res.data }, { headers: NO_STORE });
}

export function headers() {
  return { ...NO_STORE, 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
}

export function meta({ data: d }: Route.MetaArgs) {
  return [
    { title: d ? `Your order · ${d.order.storefront.name}` : 'Not found · Tably' },
    { name: 'robots', content: 'noindex' },
  ];
}

/** "Today, 18:45" / "Tomorrow, 12:00" in the restaurant's time zone. */
function when(order: PublicOnlineOrder, iso: string) {
  const tz = order.storefront.timezone;
  const at = localNow(tz, new Date(iso));
  const today = localNow(tz).date;
  return { day: at.date === today ? 'Today' : 'Tomorrow', time: minuteLabel(at.minute) };
}

export default function OrderStatus({ loaderData }: Route.ComponentProps) {
  const { order } = loaderData;
  const live = order.status === 'pending' || (order.status === 'accepted' && !order.paid);
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => void revalidate(), 10_000);
    return () => window.clearInterval(timer);
  }, [live, revalidate]);
  const pickup = when(order, order.pickupAt);
  const s = order.storefront;
  const headline = {
    pending: 'Waiting for the restaurant to confirm your order.',
    accepted: order.paid
      ? `Order #${order.number} is paid. Enjoy!`
      : order.number
        ? `Order #${order.number} is in the kitchen.`
        : 'Your order is in the kitchen.',
    rejected: 'The restaurant could not take your order.',
    expired: 'The restaurant did not confirm your order in time, so it was cancelled.',
    not_collected: `Order #${order.number} was not collected, so the restaurant closed it.`,
  }[order.status];
  const Icon = order.status === 'pending' ? Clock : order.status === 'accepted' ? Check : X;
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-90 items-center gap-2 px-3 py-2">
          <Link to={`/${s.slug}`} className="text-xl font-semibold">
            {s.name}
          </Link>
        </div>
      </header>
      <main className="mx-auto grid max-w-90 gap-2 px-3 py-3">
        <Card>
          <CardContent className="grid justify-items-center gap-1 py-3 text-center">
            <Icon
              aria-hidden
              className={
                order.status === 'accepted'
                  ? 'size-5 text-success'
                  : order.status === 'pending'
                    ? 'size-5 text-warning'
                    : 'size-5 text-danger'
              }
            />
            <h1 className="text-2xl font-semibold">Thanks, {order.guestName}</h1>
            <p role="status" data-testid="order-status" className="text-muted-foreground">
              {headline}
            </p>
            {order.status === 'rejected' && order.rejectReason ? (
              <p className="text-body">“{order.rejectReason}”</p>
            ) : null}
            {order.status === 'pending' || order.status === 'accepted' ? (
              <>
                <p className="text-amount-lg font-semibold tabular-nums">{pickup.time}</p>
                <p className="text-body-sm text-muted-foreground">
                  {pickup.day} · Pickup at {s.locationName}
                </p>
              </>
            ) : null}
            {order.status === 'pending' ? (
              <p className="text-body-sm text-muted-foreground">
                If it is not confirmed by {when(order, order.expiresAt).time}, it is cancelled and
                there is nothing to pay.
              </p>
            ) : null}
            {order.status === 'rejected' || order.status === 'expired' ? (
              <p className="text-body-sm text-muted-foreground">
                Nothing to pay.{s.phone ? ` Questions? Call ${s.phone}.` : ''}
              </p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="grid gap-1 py-2 text-body">
            <ul className="grid gap-0.5" aria-label="Your order">
              {order.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-1">
                  <span>
                    {l.quantity} × {l.name}
                    {l.modifiers.length > 0 ? (
                      <span className="block text-body-sm text-muted-foreground">
                        {l.modifiers.join(' · ')}
                      </span>
                    ) : null}
                  </span>
                  <span className="tabular-nums">{formatMinor(l.grossMinor)}</span>
                </li>
              ))}
            </ul>
            <dl className="grid grid-cols-[1fr_auto] gap-x-1 border-t border-border pt-1">
              <dt className="text-muted-foreground">Tax</dt>
              <dd className="text-right tabular-nums">{formatMinor(order.taxMinor)}</dd>
              <dt className="font-semibold">
                {order.paid ? 'Paid' : order.status === 'accepted' ? 'To pay at pickup' : 'Total'}
              </dt>
              <dd className="text-right font-semibold tabular-nums" data-testid="order-total">
                {formatMinor(order.totalMinor)}
              </dd>
            </dl>
          </CardContent>
        </Card>
        {live ? (
          <p className="text-center text-body-sm text-muted-foreground">
            This page updates by itself. Keep it to follow your order.
          </p>
        ) : null}
        <p data-testid="privacy-notice" className="text-center text-body-sm text-muted-foreground">
          {GUEST_PRIVACY_NOTICE}
        </p>
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-90 flex-col items-center justify-center gap-2 p-3 text-center">
      <h1 className="text-2xl font-semibold">We couldn’t find that order</h1>
      <p className="text-muted-foreground">Check the link you were given when you ordered.</p>
    </main>
  );
}
