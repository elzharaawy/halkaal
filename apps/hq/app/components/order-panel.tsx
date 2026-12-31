import {
  discountLabel,
  formatMinor,
  METHOD_LABEL,
  phoneLabel,
  voidApproval,
  type OrderDetailLine,
  type OrderDetails,
  type Payment,
  type TimelineEvent,
} from '@tably/domain';
import {
  Badge,
  cn,
  Sheet,
  SheetContent,
  StatusPill,
  tabNavItemActiveClass,
  tabNavItemClass,
  type BadgeTone,
} from '@tably/ui';
import {
  ArrowLeftRight,
  Ban,
  LockOpen,
  Merge,
  UserCheck,
  Check,
  ChefHat,
  Clock,
  CreditCard,
  Gift,
  Percent,
  Globe,
  Send,
  ShieldAlert,
  Undo2,
  User,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link, useFetcher, useLocation, useSearchParams } from 'react-router';
import { checkNotes, CheckPill } from './check-pill';
import type { OrderDetailsResult } from '../routes/order-details';
import { usePermissions } from './bits';

const PARAM = 'order';

/** Opens a bill in the side panel, over the page it is named on. Plain text for someone who may not see bills. */
export function OrderLink({ id, children }: { id: string | null; children: ReactNode }) {
  const permissions = usePermissions();
  const { pathname, search } = useLocation();
  if (!id || !(permissions.includes('pos:use') || permissions.includes('reports:read')))
    return <>{children}</>;
  const query = new URLSearchParams(search);
  query.set(PARAM, id);
  return (
    <Link
      to={`${pathname}?${query.toString()}`}
      preventScrollReset
      className="rounded-sm font-medium text-primary tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      {children}
    </Link>
  );
}

/** The order panel (design "Order detail side sheet"): open while the address names an order. */
export function OrderPanel() {
  const [params, setParams] = useSearchParams();
  const id = params.get(PARAM);
  const { load, data } = useFetcher<OrderDetailsResult>({ key: 'order-panel' });
  useEffect(() => {
    if (id) void load(`/orders/${encodeURIComponent(id)}`);
  }, [id, load]);
  const close = () =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        next.delete(PARAM);
        return next;
      },
      { preventScrollReset: true },
    );
  // What is loaded may still be the bill looked at before.
  const result = data?.id === id ? data : undefined;
  const order = result?.order;
  return (
    <Sheet open={!!id} onOpenChange={(open) => (open ? undefined : close())}>
      <SheetContent
        className="w-[min(100%,460px)] gap-0 p-0 [&>div:first-child]:px-3 [&>div:first-child]:pb-2 [&>div:first-child]:pr-8 [&>div:first-child]:pt-2.5"
        title={
          order ? (
            <span className="flex items-center justify-between gap-1">
              Order #{order.orderNumber} <Status order={order} />
            </span>
          ) : (
            'Order'
          )
        }
        description={
          order
            ? [
                order.locationName,
                order.tableName ? `Table ${order.tableName}` : 'Takeaway',
                `${order.covers} ${order.covers === 1 ? 'cover' : 'covers'}`,
                order.openedByName,
                order.serverName && order.serverName !== order.openedByName
                  ? `now ${order.serverName}’s bill`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
      >
        {order ? (
          <Details key={order.id} order={order} />
        ) : (
          <p
            role={result?.error ? 'alert' : 'status'}
            className="border-t p-3 text-muted-foreground"
          >
            {result?.error ?? 'Loading…'}
          </p>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Status({ order: o }: { order: OrderDetails }) {
  if (o.status === 'open') return <StatusPill tone="info">Open</StatusPill>;
  if (o.mergedInto) return <StatusPill tone="neutral">Joined</StatusPill>;
  if (o.status === 'void') return <StatusPill tone="danger">Cancelled</StatusPill>;
  if (o.money && o.money.refundedMinor > 0)
    return (
      <StatusPill tone="warning">
        {o.money.refundedMinor >= o.money.paidMinor ? 'Refunded' : 'Part refunded'}
      </StatusPill>
    );
  return (
    <StatusPill tone="success">
      {o.status === 'paid' && o.totalMinor > 0 ? 'Paid' : 'Closed'}
    </StatusPill>
  );
}

type Tab = 'timeline' | 'items' | 'payments' | 'audit';

function Details({ order: o }: { order: OrderDetails }) {
  const [tab, setTab] = useState<Tab>('timeline');
  const ids = useId();
  const tabs = [
    { key: 'timeline' as const, label: 'Timeline' },
    { key: 'items' as const, label: 'Items' },
    ...(o.money ? [{ key: 'payments' as const, label: 'Payments' }] : []),
    { key: 'audit' as const, label: 'Audit' },
  ];
  const due = o.money && o.status === 'open';
  return (
    <div className="flex h-full flex-col border-t">
      <div role="tablist" aria-label="Order" className="mx-3 flex shrink-0 gap-3 border-b">
        {tabs.map((t, i) => (
          <button
            key={t.key}
            id={`${ids}-${t.key}`}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            aria-controls={`${ids}-panel`}
            tabIndex={tab === t.key ? 0 : -1}
            onClick={() => setTab(t.key)}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
              if (!step) return;
              const next = tabs[(i + step + tabs.length) % tabs.length]!;
              setTab(next.key);
              document.getElementById(`${ids}-${next.key}`)?.focus();
            }}
            className={cn(tabNavItemClass, tab === t.key && tabNavItemActiveClass)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${ids}-panel`}
        aria-labelledby={`${ids}-${tab}`}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto px-3 py-2.5 focus-visible:outline-none"
      >
        {o.mergedInto ? (
          <p role="note" className="mb-2 rounded-md bg-info-soft px-1.5 py-1 text-body">
            Joined into <OrderLink id={o.mergedInto.orderId}>#{o.mergedInto.orderNumber}</OrderLink>
            . Everything on it is on that bill.
          </p>
        ) : null}
        {tab === 'timeline' ? <Timeline order={o} /> : null}
        {tab === 'items' ? <Items order={o} /> : null}
        {tab === 'payments' && o.money ? <Money order={o} money={o.money} /> : null}
        {tab === 'audit' ? <Audit order={o} /> : null}
      </div>
      <div className="flex shrink-0 justify-between border-t px-3 py-2 text-title-sm font-semibold tabular-nums">
        <span>{due ? 'Balance due' : 'Total'}</span>
        <span>{formatMinor(due ? o.money!.balanceMinor : o.totalMinor)}</span>
      </div>
    </div>
  );
}

const EVENT: Record<TimelineEvent['kind'], { icon: LucideIcon; tone: string }> = {
  online: { icon: Globe, tone: 'bg-info-soft text-info' },
  opened: { icon: User, tone: 'bg-info-soft text-info' },
  sent: { icon: Send, tone: 'bg-primary-soft text-primary' },
  ready: { icon: ChefHat, tone: 'bg-success-soft text-success' },
  void: { icon: X, tone: 'bg-danger-soft text-danger' },
  comp: { icon: Gift, tone: 'bg-warning-soft text-warning' },
  discount: { icon: Percent, tone: 'bg-warning-soft text-warning' },
  refused: { icon: ShieldAlert, tone: 'bg-danger-soft text-danger' },
  payment: { icon: CreditCard, tone: 'bg-success-soft text-success' },
  refund: { icon: Undo2, tone: 'bg-danger-soft text-danger' },
  closed: { icon: Check, tone: 'bg-muted text-muted-foreground' },
  cancelled: { icon: Ban, tone: 'bg-danger-soft text-danger' },
  moved: { icon: ArrowLeftRight, tone: 'bg-info-soft text-info' },
  joined: { icon: Merge, tone: 'bg-info-soft text-info' },
  items_moved: { icon: ArrowLeftRight, tone: 'bg-info-soft text-info' },
  handed_over: { icon: UserCheck, tone: 'bg-info-soft text-info' },
  unlocked: { icon: LockOpen, tone: 'bg-warning-soft text-warning' },
  waiting: { icon: Clock, tone: 'bg-warning-soft text-warning' },
};

/** The time on the location's clock, with the day when it is not the day the bill was opened. */
function clock(iso: string, order: OrderDetails) {
  const day = (at: string) =>
    new Date(at).toLocaleDateString('en-US', {
      timeZone: order.timezone,
      month: 'short',
      day: 'numeric',
    });
  const time = new Date(iso).toLocaleTimeString('en-US', {
    timeZone: order.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return { time, day: day(iso) === day(order.openedAt) ? null : day(iso) };
}

function Timeline({ order: o }: { order: OrderDetails }) {
  return (
    <ol>
      {o.timeline.map((e, i) => {
        const { icon: Icon, tone } = EVENT[e.kind];
        const at = e.at ? clock(e.at, o) : null;
        return (
          <li key={i} className="flex gap-2">
            <div className="w-5 shrink-0 pt-0.5 text-body-sm tabular-nums text-muted-foreground">
              {at ? (
                <time dateTime={e.at!}>
                  {at.time}
                  {at.day ? <span className="block text-caption">{at.day}</span> : null}
                </time>
              ) : null}
            </div>
            <div className="flex flex-col items-center">
              <span
                className={cn('flex size-3.5 items-center justify-center rounded-full', tone)}
                aria-hidden
              >
                <Icon className="size-1.75" />
              </span>
              {i < o.timeline.length - 1 ? <span className="w-px flex-1 bg-border" /> : null}
            </div>
            <div className="min-w-0 flex-1 pb-3 pt-0.5">
              <p className="font-semibold">{e.title}</p>
              {e.detail ? <p className="text-body-sm text-muted-foreground">{e.detail}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const Line = ({
  label,
  value,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  className?: string;
}) => (
  <div className={cn('flex justify-between gap-2', className)}>
    <dt>{label}</dt>
    <dd className="tabular-nums">{value}</dd>
  </div>
);

const approved = (name: string | null) => (name ? `, approved by ${name}` : '');

function Item({ line: l }: { line: OrderDetailLine }) {
  const free = l.comps.reduce((n, c) => n + c.quantity, 0);
  const gone = l.void !== null;
  const tags: { tone: BadgeTone; text: string }[] = [
    ...(gone ? [{ tone: 'danger' as const, text: 'Voided' }] : []),
    ...(l.status === 'pending' ? [{ tone: 'neutral' as const, text: 'Not sent' }] : []),
    ...(free > 0
      ? [{ tone: 'warning' as const, text: free === l.quantity ? 'Free' : `${free} free` }]
      : []),
    ...(l.refundedQuantity > 0
      ? [{ tone: 'danger' as const, text: `${l.refundedQuantity} refunded` }]
      : []),
  ];
  const under = [l.modifiers.join(', '), l.course, l.station, l.seat ? `Seat ${l.seat}` : null];
  return (
    <li className="grid gap-0.25 border-b py-1.5 first:pt-0">
      <div className="flex items-start justify-between gap-2">
        <span className={cn('font-medium', gone && 'text-muted-foreground line-through')}>
          {l.quantity} × {l.name}
        </span>
        <span className="tabular-nums">{formatMinor(l.netMinor + l.discountMinor)}</span>
      </div>
      <p className="text-body-sm text-muted-foreground">{under.filter(Boolean).join(' · ')}</p>
      {l.note ? <p className="text-body-sm text-muted-foreground">“{l.note}”</p> : null}
      {tags.length ? (
        <div className="flex flex-wrap gap-0.5">
          {tags.map((t) => (
            <Badge key={t.text} tone={t.tone}>
              {t.text}
            </Badge>
          ))}
        </div>
      ) : null}
      {l.void ? (
        <p className="text-body-sm text-muted-foreground">
          {l.void.reason ?? 'No reason'} · {l.void.byName ?? 'Unknown'}
          {l.void.askedByName ? ` · ${voidApproval(l.void)}` : approved(l.void.approvedByName)}
        </p>
      ) : null}
      {l.discount && !gone ? (
        <p className="text-body-sm text-muted-foreground">
          {[discountLabel(l.discount), l.discount.reason, l.discount.byName]
            .filter(Boolean)
            .join(' · ')}
          {approved(l.discount.approvedByName)}
        </p>
      ) : null}
      {l.comps.map((c, i) => (
        <p key={i} className="text-body-sm text-muted-foreground">
          {c.quantity} free: {c.reason} · {c.byName}
          {approved(c.approvedByName)}
        </p>
      ))}
    </li>
  );
}

function Items({ order: o }: { order: OrderDetails }) {
  return (
    <div className="grid gap-2">
      {o.guest ? (
        <div className="rounded-lg bg-muted p-1.5">
          <p className="font-medium">
            {o.guest.name}
            {o.guest.phone ? ` · ${phoneLabel(o.guest.phone)}` : ''}
          </p>
          <p className="text-body-sm text-muted-foreground">
            Online order, pickup at {clock(o.guest.pickupAt, o).time}
          </p>
        </div>
      ) : null}
      {o.note ? <p className="text-muted-foreground">“{o.note}”</p> : null}
      {o.lines.length ? (
        <ul aria-label="Items">
          {o.lines.map((l) => (
            <Item key={l.id} line={l} />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">Nothing was ordered.</p>
      )}
      <dl className="grid gap-0.5">
        <Line label="Subtotal" value={formatMinor(o.subtotalMinor)} />
        {o.discounts.map((d, i) => (
          <Line
            key={i}
            label={d.item ? `${d.label} on ${d.item}` : d.label}
            value={`−${formatMinor(d.amountMinor)}`}
          />
        ))}
        {o.discounts.length === 0 ? (
          <Line label="Discounts" value="None" className="text-muted-foreground" />
        ) : null}
        {o.freeMinor > 0 ? (
          <Line
            label="Given free (not charged)"
            value={formatMinor(o.freeMinor)}
            className="text-muted-foreground"
          />
        ) : null}
        <Line label="Tax" value={formatMinor(o.taxMinor)} />
        <Line label="Total" value={formatMinor(o.totalMinor)} className="font-semibold" />
      </dl>
    </div>
  );
}

function Taken({ payment: p, order }: { payment: Payment; order: OrderDetails }) {
  const refund = p.kind === 'refund';
  const at = clock(p.createdAt, order);
  return (
    <li className="grid gap-0.25 border-b py-1.5 first:pt-0">
      <div className="flex justify-between gap-2 font-medium">
        <span>
          {[METHOD_LABEL[p.method], p.customerName, p.label].filter(Boolean).join(' · ')}
          {p.reference ? (
            <span className="font-normal text-muted-foreground"> · code {p.reference}</span>
          ) : null}{' '}
          <CheckPill check={p.check} />
        </span>
        <span className={cn('tabular-nums', refund && 'text-danger')}>
          {refund ? '−' : ''}
          {formatMinor(p.amountMinor + p.tipMinor)}
        </span>
      </div>
      <p className="text-body-sm text-muted-foreground">
        {[
          at.day,
          at.time,
          p.takenByName,
          p.tipMinor > 0 ? `${formatMinor(p.tipMinor)} tip` : null,
          !refund && p.method === 'cash' && p.changeMinor > 0
            ? `${formatMinor(p.changeMinor)} change`
            : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {refund ? (
        <p className="text-body-sm text-muted-foreground">
          {p.reason}
          {approved(p.approvedByName)}
        </p>
      ) : null}
      {checkNotes(p.check).map((n, i) => (
        <p key={i} className="text-body-sm text-muted-foreground">
          {n}
        </p>
      ))}
    </li>
  );
}

function Money({
  order,
  money: m,
}: {
  order: OrderDetails;
  money: NonNullable<OrderDetails['money']>;
}) {
  return (
    <div className="grid gap-3">
      <section aria-label="Payments" className="grid gap-1">
        <h3 className="font-semibold">Payments</h3>
        {m.payments.length ? (
          <ul>
            {m.payments.map((p) => (
              <Taken key={p.id} payment={p} order={order} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No payment taken.</p>
        )}
      </section>
      <section aria-label="Refunds" className="grid gap-1">
        <h3 className="font-semibold">Refunds</h3>
        {m.refunds.length ? (
          <ul>
            {m.refunds.map((p) => (
              <Taken key={p.id} payment={p} order={order} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Nothing refunded.</p>
        )}
      </section>
      <dl className="grid gap-0.5">
        <Line label="Paid towards the bill" value={formatMinor(m.paidMinor)} />
        <Line label="Tips" value={formatMinor(m.tipsMinor)} />
        {m.refundedMinor > 0 ? (
          <Line label="Refunded, tips included" value={`−${formatMinor(m.refundedMinor)}`} />
        ) : null}
        <Line label="Balance" value={formatMinor(m.balanceMinor)} className="font-semibold" />
      </dl>
    </div>
  );
}

function Audit({ order: o }: { order: OrderDetails }) {
  return (
    <div className="grid gap-3">
      <section aria-label="Staff" className="grid gap-1">
        <h3 className="font-semibold">Staff</h3>
        {o.staff.length ? (
          <ul>
            {o.staff.map((s) => (
              <li key={s.name} className="border-b py-1 first:pt-0">
                <p className="font-medium">{s.name}</p>
                <p className="text-body-sm text-muted-foreground">{s.did.join(' · ')}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Nobody is named on this order.</p>
        )}
      </section>
      {o.journal ? (
        <section aria-label="Books" className="grid gap-1">
          <h3 className="font-semibold">In the books</h3>
          {o.journal.length ? (
            <ul>
              {o.journal.map((j) => (
                <li key={j.id} className="flex justify-between gap-2 border-b py-1 first:pt-0">
                  <span>
                    <Link to={`/finance/journal/${j.id}`} className="text-primary hover:underline">
                      {j.ref ?? 'Entry'}
                    </Link>{' '}
                    <span className="text-muted-foreground">
                      {j.label} · {j.entryDate}
                    </span>
                  </span>
                  <span className="tabular-nums">{formatMinor(j.amountMinor)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              {o.status === 'open'
                ? 'Nothing posts until the bill is paid.'
                : 'Nothing was posted.'}
            </p>
          )}
        </section>
      ) : null}
    </div>
  );
}
