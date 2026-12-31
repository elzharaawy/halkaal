import {
  ORDER_AUDIT_DAYS,
  ORDER_AUDIT_KIND_LABEL,
  ORDER_AUDIT_KINDS,
  orderAuditSignOffInputSchema,
  voidApproval,
  type Location,
  type OrderAudit,
  type OrderAuditItem,
  type OrderAuditKind,
} from '@tably/domain';
import {
  Button,
  Card,
  cn,
  Input,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabNav,
  tabNavItemActiveClass,
  tabNavItemClass,
  type BadgeTone,
} from '@tably/ui';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { fail, FormError, PageHeader, usePermissions, type ActionResult } from '../components/bits';
import { OrderLink } from '../components/order-panel';
import { Pager } from '../components/pager';
import { QuerySelect, useQueryLink } from '../components/sales-report-bar';
import { api, apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { offsetOf } from '../lib/sales-report.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/order-audit';

export const meta: Route.MetaFunction = () => [{ title: 'Order audit · Tably HQ' }];
export const handle: PageHandle = { section: 'Operations', title: 'Order audit' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const query = new URL(request.url).searchParams;
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const wanted = query.get('location') ?? (await readLocationId(request));
  const anchor = locations.find((l) => l.id === wanted) ?? locations[0];
  if (!anchor) throw new Response('Add a location first', { status: 404 });
  const choices = locations.filter((l) => l.businessId === anchor.businessId);
  const location = choices.length === 1 ? anchor : choices.find((l) => l.id === wanted);
  const view = query.get('view') === 'signed' ? 'signed' : 'open';
  const kind = ORDER_AUDIT_KINDS.find((k) => k === query.get('kind')) ?? null;
  const ask = new URLSearchParams({ view, offset: offsetOf(query) });
  if (location) ask.set('locationId', location.id);
  if (kind) ask.set('kind', kind);
  const inbox = await apiOrThrow<OrderAudit>(
    context,
    `/businesses/${anchor.businessId}/order-audit?${ask}`,
  );
  return {
    inbox,
    kind,
    locationId: location?.id ?? 'all',
    choices: choices.map((l) => ({ id: l.id, name: l.name })),
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const input = orderAuditSignOffInputSchema.safeParse({
    items: form.getAll('item').map((v) => {
      const [kind, id] = String(v).split(':');
      return { kind, id };
    }),
    note: String(form.get('note') ?? '').trim() || null,
  });
  if (!input.success) return fail(input.error.issues[0]?.message ?? 'Choose what to sign off');
  const result = await api<{ signed: number }>(
    context,
    `/businesses/${String(form.get('businessId'))}/order-audit/sign-offs`,
    { method: 'POST', body: input.data },
  );
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

const TONE: Record<OrderAuditKind, BadgeTone> = {
  void: 'warning',
  refund: 'danger',
  sync: 'info',
  flag: 'neutral',
  discount: 'warning',
};
const TILE: Record<OrderAuditKind, string> = {
  void: 'Voids',
  refund: 'Refunds',
  sync: 'Sync problems',
  flag: 'Staff access',
  discount: 'Discounts',
};
const keyOf = (r: OrderAuditItem) => `${r.kind}:${r.id}`;

/** Why an item has no box to tick. */
function Blocked({ item }: { item: OrderAuditItem }) {
  const permissions = usePermissions();
  if (item.blocked === 'own')
    return (
      <span className="text-body-sm text-muted-foreground">
        You did this: someone else signs it off
      </span>
    );
  return permissions.includes('devices:manage') ? (
    <Link to="/devices/sync" className="text-body-sm text-primary hover:underline">
      Fix it in Relay sync first
    </Link>
  ) : (
    <span className="text-body-sm text-muted-foreground">Not fixed yet: ask an owner</span>
  );
}

export default function OrderAuditPage({ loaderData }: Route.ComponentProps) {
  const { inbox, kind, locationId, choices } = loaderData;
  const link = useQueryLink();
  const fetcher = useFetcher<ActionResult>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const open = inbox.view === 'open';
  const ready = inbox.rows.filter((r) => !r.signOff && !r.blocked).map(keyOf);
  // Only what is on the page now: a signed row leaves, and so does its tick.
  const chosen = ready.filter((k) => picked.has(k));
  const all = ready.length > 0 && chosen.length === ready.length;
  const waiting = Object.values(inbox.waiting).reduce((n, c) => n + c, 0);
  const toggle = (key: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Look at each void, refund and sync problem once, and sign it off. Signing off changes nothing on the bill."
        actions={
          choices.length > 1 ? (
            <QuerySelect
              id="audit-location"
              name="location"
              label="Location"
              value={locationId}
              options={[
                { value: 'all', label: 'All locations' },
                ...choices.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
          ) : null
        }
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        {ORDER_AUDIT_KINDS.map((k) => (
          <StatTile key={k} label={TILE[k]} value={String(inbox.waiting[k])} detail="to sign off" />
        ))}
      </div>
      <TabNav label="Inbox">
        {(
          [
            { view: 'open', label: `To sign off (${waiting})` },
            { view: 'signed', label: 'Signed off' },
          ] as const
        ).map((t) => (
          <Link
            key={t.view}
            to={link({ view: t.view, offset: null })}
            aria-current={t.view === inbox.view ? 'page' : undefined}
            className={cn(tabNavItemClass, t.view === inbox.view && tabNavItemActiveClass)}
          >
            {t.label}
          </Link>
        ))}
      </TabNav>
      <fetcher.Form method="post" className="grid gap-2" onSubmit={() => setPicked(new Set())}>
        <input type="hidden" name="businessId" value={inbox.businessId} />
        {chosen.map((k) => (
          <input key={k} type="hidden" name="item" value={k} />
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {open ? (
            <div className="flex flex-wrap items-center gap-1">
              <label htmlFor="audit-note" className="sr-only">
                Note for the sign-off
              </label>
              <Input
                id="audit-note"
                name="note"
                maxLength={200}
                placeholder="Note (optional)"
                className="w-32"
              />
              <Button type="submit" disabled={chosen.length === 0 || fetcher.state !== 'idle'}>
                <Check aria-hidden /> Sign off{chosen.length ? ` ${chosen.length}` : ''}
              </Button>
            </div>
          ) : (
            <span />
          )}
          <p className="text-body text-muted-foreground">
            {open
              ? `The last ${ORDER_AUDIT_DAYS} days. A sync problem stays until it is fixed.`
              : 'A sign-off is kept for good and cannot be changed.'}
          </p>
        </div>
        <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      </fetcher.Form>
      <QuerySelect
        key={`kind-${kind}`}
        id="audit-kind"
        name="kind"
        label="Kind"
        value={kind ?? ''}
        options={[
          { value: '', label: 'Everything' },
          ...ORDER_AUDIT_KINDS.map((k) => ({ value: k, label: TILE[k] })),
        ]}
      />
      <Card className="overflow-hidden p-0">
        <Table aria-label={open ? 'To sign off' : 'Signed off'}>
          <TableHeader>
            <TableRow>
              {open ? (
                <TableHead className="w-5">
                  <input
                    type="checkbox"
                    aria-label="Choose everything on this page"
                    checked={all}
                    disabled={ready.length === 0}
                    onChange={() => setPicked(new Set(all ? [] : ready))}
                    className="size-2 accent-primary"
                  />
                </TableHead>
              ) : null}
              <TableHead>What</TableHead>
              <TableHead>When</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>By</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>{open ? 'Sign-off' : 'Signed off by'}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {inbox.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  {open ? 'Nothing waits for a sign-off.' : 'Nothing has been signed off yet.'}
                </TableCell>
              </TableRow>
            ) : null}
            {inbox.rows.map((r) => (
              <TableRow key={keyOf(r)} className="[&>td]:py-1">
                {open ? (
                  <TableCell>
                    {r.blocked ? null : (
                      <input
                        type="checkbox"
                        aria-label={`Choose ${r.what}${r.orderNumber ? `, order #${r.orderNumber}` : ''}`}
                        checked={picked.has(keyOf(r))}
                        onChange={() => toggle(keyOf(r))}
                        className="size-2 accent-primary"
                      />
                    )}
                  </TableCell>
                ) : null}
                <TableCell>
                  <StatusPill tone={TONE[r.kind]}>{ORDER_AUDIT_KIND_LABEL[r.kind]}</StatusPill>
                  <span className="mt-0.5 block">{r.what}</span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {timeIn(r.at, r.timezone)}
                  <span className="block text-body-sm text-muted-foreground">{r.locationName}</span>
                </TableCell>
                <TableCell>
                  {r.orderNumber ? (
                    <OrderLink id={r.orderId}>#{r.orderNumber}</OrderLink>
                  ) : (
                    <span className="text-muted-foreground">–</span>
                  )}
                </TableCell>
                <TableCell className="max-w-40">{r.reason ?? '–'}</TableCell>
                <TableCell>
                  {r.byName ? (r.kind === 'sync' ? `Fixed by ${r.byName}` : r.byName) : '–'}
                  {r.askedByName || r.approvedByName ? (
                    <span className="block text-body-sm text-muted-foreground">
                      {r.askedByName ? voidApproval(r) : `Approved by ${r.approvedByName}`}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.amountMinor === null ? '–' : formatMoney(r.amountMinor)}
                </TableCell>
                <TableCell>
                  {r.signOff ? (
                    <>
                      {r.signOff.byName}
                      {r.signOff.own ? (
                        <StatusPill tone="warning" className="ml-1">
                          Own
                        </StatusPill>
                      ) : null}
                      <span className="block text-body-sm text-muted-foreground">
                        {timeIn(r.signOff.at, r.timezone)}
                        {r.signOff.note ? ` · ${r.signOff.note}` : ''}
                      </span>
                    </>
                  ) : r.blocked ? (
                    <Blocked item={r} />
                  ) : (
                    <span className="text-muted-foreground">Waiting</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Pager list={inbox} shown={inbox.rows.length} />
    </div>
  );
}
