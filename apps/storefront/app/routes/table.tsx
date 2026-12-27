import {
  formatMinor,
  MAX_TABLE_LINE_QUANTITY,
  MAX_TABLE_LINES,
  minuteLabel,
  type PublicMenu,
  type PublicTable,
  type PublicTableRequest,
  type TableClosedReason,
  type TableQuote,
  type TableRequestResult,
} from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle, StatusPill } from '@tably/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { data, useFetcher } from 'react-router';
import { BasketList, BasketTotals } from '../components/basket-list';
import { HumanCheck } from '../components/human-check';
import { CategoryNav, MenuList, NoStorefront, StoreHeader } from '../components/menu';
import { addLine, type BasketLine } from '../lib/basket';
import { humanSiteKey, publicApi, sharedStorefront } from '../lib/api.server';
import { guestAddress } from '../lib/guest.server';
import { localNow, todayLabel } from '../lib/hours';
import { useSent } from '../lib/sent';
import { useBasket } from '../lib/use-basket';
import { useLiveMenu } from '../lib/use-live-menu';
import type { Route } from './+types/table';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * A table's page, from the QR code on it (docs/phase-8-plan.md §10, design `table-order`): choose from the menu and send it to
 * the waiter. The code in the address is a secret: never cached, never indexed, sent on in no referrer and hidden in logs. A
 * renewed code or a removed table shows the menu without a basket.
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  const found = await sharedStorefront(params.slug);
  if (!found) throw data('No such storefront', { status: 404, headers: NO_STORE });
  const table = await publicApi<PublicTable>(
    `/storefronts/${encodeURIComponent(params.slug)}/table`,
    {
      method: 'POST',
      body: JSON.stringify({ code: params.code }),
      headers: guestAddress(request),
    },
  );
  return data(
    {
      ...found,
      /** Null: the code is not in use (any more). */
      table: table.data ? table.data.table : null,
      closed: table.data
        ? table.data.closedReason
        : table.status === 404 || table.status === 400
          ? null
          : ('unavailable' as const),
      today: todayLabel(found.store),
      humanSiteKey: humanSiteKey(),
    },
    { headers: NO_STORE },
  );
}

/** Prices the basket, or sends it to the waiter (`intent: 'send'`). The code comes from the address, not from the page. */
export async function action({ request, params }: Route.ActionArgs) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { intent, ...order } = body ?? {};
  const path = `/storefronts/${encodeURIComponent(params.slug)}/table`;
  const init = {
    method: 'POST',
    body: JSON.stringify({ ...order, code: params.code }),
    headers: guestAddress(request),
  };
  if (intent === 'send') {
    const res = await publicApi<TableRequestResult>(`${path}/requests`, init);
    if (res.data) return data({ sent: res.data.token }, { headers: NO_STORE });
    return data(
      {
        error:
          res.status === 404
            ? 'This code no longer takes orders. Ask your waiter.'
            : [400, 403, 409, 503].includes(res.status) || res.code === 'TOO_MANY_TABLE_REQUESTS'
              ? (res.error ?? 'Your order could not be sent')
              : res.status === 429
                ? 'Too many orders from here: ask your waiter'
                : 'Your order could not be sent right now: try again, or ask your waiter',
      },
      { headers: NO_STORE },
    );
  }
  const res = await publicApi<TableQuote>(`${path}/quotes`, init);
  if (res.data) return data({ quote: res.data }, { headers: NO_STORE });
  return data(
    {
      error:
        res.status === 429
          ? 'Too many changes at once: wait a moment'
          : [400, 409, 503].includes(res.status)
            ? (res.error ?? 'Your order could not be priced')
            : 'Your order could not be priced right now',
    },
    { headers: NO_STORE },
  );
}

export function headers() {
  return { ...NO_STORE, 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
}

export function meta({ data: d }: Route.MetaArgs) {
  return [
    {
      title: d ? `${d.store.name} · ${d.table ? `Table ${d.table}` : 'Menu'}` : 'Not found · Tably',
    },
    { name: 'robots', content: 'noindex' },
  ];
}

const CLOSED: Record<TableClosedReason, string> = {
  off: 'To order, ask your waiter.',
  unavailable: 'Ordering from the table does not work right now. Ask your waiter.',
  offline: 'Ordering from the table does not work right now. Ask your waiter.',
  paused: 'Orders from the table are paused for a little while. Ask your waiter.',
  closed: 'The restaurant is closed right now.',
};

export default function Table({ loaderData }: Route.ComponentProps) {
  const { table, closed, humanSiteKey: siteKey } = loaderData;
  const { store, menu, today } = useLiveMenu(loaderData.store.slug, loaderData);
  // A basket of its own: what was put together for pickup on this phone stays apart.
  const [lines, update] = useBasket(`${store.slug}@table`);
  const { requests, add } = useSent(store.slug);
  const open = table !== null && closed === null;
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <StoreHeader store={store} what={table ? `Table ${table}` : 'Menu'} today={today} />
      <div className="mx-auto grid max-w-150 gap-3 px-3 py-3 md:grid-cols-[180px_1fr_320px]">
        <div className="grid content-start gap-1.5 md:order-last">
          <div role="note" className="rounded-xl bg-primary-soft p-2">
            {table ? (
              <strong className="block font-semibold">You are at Table {table}</strong>
            ) : null}
            {open
              ? 'Choose from the menu and send it to your waiter. You pay at the table as always.'
              : table === null && closed === null
                ? 'This code no longer takes orders. Ask your waiter.'
                : CLOSED[closed!]}
          </div>
          {open ? (
            <TableOrder menu={menu} lines={lines} update={update} siteKey={siteKey} onSent={add} />
          ) : null}
          {requests.length > 0 ? <SentList requests={requests} timezone={store.timezone} /> : null}
        </div>
        <CategoryNav menu={menu} />
        <main className={`flex min-w-0 flex-col gap-4 ${count > 0 && open ? 'pb-9 md:pb-0' : ''}`}>
          <MenuList
            menu={menu}
            onAdd={open ? (line) => update((now) => withinTable(addLine(now, line))) : null}
          />
          <p className="text-body-sm text-muted-foreground">Prices are before tax.</p>
        </main>
      </div>
      {open && count > 0 ? (
        <div className="fixed inset-x-0 bottom-0 border-t border-border bg-surface p-1.5 md:hidden">
          <Button asChild size="lg" className="w-full">
            <a href="#order">
              Your order · {count} {count === 1 ? 'item' : 'items'}
            </a>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** A table sends at most so many lines, and so many of each. */
const withinTable = (lines: BasketLine[]) =>
  lines
    .slice(0, MAX_TABLE_LINES)
    .map((l) => ({ ...l, quantity: Math.min(MAX_TABLE_LINE_QUANTITY, l.quantity) }));

type QuoteAnswer = { quote: TableQuote; error?: undefined } | { quote?: undefined; error: string };
type SendAnswer = { sent: string; error?: undefined } | { sent?: undefined; error: string };

function TableOrder({
  menu,
  lines,
  update,
  siteKey,
  onSent,
}: {
  menu: PublicMenu;
  lines: readonly BasketLine[];
  update: (change: (lines: BasketLine[]) => BasketLine[]) => void;
  siteKey: string | null;
  onSent: (token: string) => void;
}) {
  const pricing = useFetcher<QuoteAnswer>();
  const sending = useFetcher<SendAnswer>();
  const request = JSON.stringify({ lines });
  // Priced again when the menu changes too: something in the basket may have sold out.
  const menuNow = useMemo(() => JSON.stringify(menu), [menu]);
  const { submit } = pricing;
  useEffect(() => {
    if ((JSON.parse(request) as { lines: BasketLine[] }).lines.length > 0)
      void submit(request, { method: 'post', encType: 'application/json' });
  }, [request, submit, menuNow]);
  const answer = lines.length > 0 ? pricing.data : undefined;
  const quote = answer?.quote;
  const current =
    quote && quote.lines.length + quote.problems.length === lines.length ? quote : undefined;

  // One key per order as sent: a double tap or a retry gives the same order, a changed one gets a new key.
  const attempt = useRef<{ key: string; body: string } | null>(null);
  const [humanToken, setHumanToken] = useState<string | null>(null);
  const done = useRef<string | null>(null);
  const token = sending.data?.sent;
  useEffect(() => {
    if (!token || done.current === token) return;
    done.current = token;
    attempt.current = null;
    onSent(token);
    update(() => []);
  }, [token, onSent, update]);
  const send = () => {
    if (attempt.current?.body !== request)
      attempt.current = { key: crypto.randomUUID(), body: request };
    void sending.submit(
      JSON.stringify({
        intent: 'send',
        idempotencyKey: attempt.current!.key,
        lines,
        ...(humanToken ? { humanToken } : {}),
      }),
      { method: 'post', encType: 'application/json' },
    );
  };
  const busy = sending.state !== 'idle';

  return (
    <Card id="order" className="scroll-mt-2">
      <CardHeader>
        <CardTitle>Your order</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1.5 text-body">
        {lines.length === 0 ? (
          <p className="text-muted-foreground">
            {token ? 'Sent. Choose more whenever you like.' : 'Choose something from the menu.'}
          </p>
        ) : (
          <>
            <BasketList
              menu={menu}
              lines={lines}
              priced={current}
              update={(change) => update((now) => withinTable(change(now)))}
            />
            <BasketTotals menu={menu} lines={lines} priced={current} />
            {answer?.error ? (
              <p role="alert" className="text-body-sm text-danger">
                {answer.error}
              </p>
            ) : null}
            <HumanCheck siteKey={siteKey} onToken={setHumanToken} resetKey={sending.data} />
            {sending.data?.error ? (
              <p role="alert" className="text-body-sm text-danger">
                {sending.data.error}
              </p>
            ) : null}
            <Button
              type="button"
              size="lg"
              disabled={busy || !current || current.problems.length > 0 || !humanToken}
              onClick={send}
            >
              {busy
                ? 'Sending…'
                : `Send to the waiter${current ? ` · ${formatMinor(current.totalMinor)}` : ''}`}
            </Button>
            <p className="text-body-sm text-muted-foreground">
              Nothing is cooked before your waiter accepts it. We ask for no name and no phone
              number.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const LOOK = {
  pending: { tone: 'warning', label: 'Waiting for the waiter' },
  accepted: { tone: 'success', label: 'Accepted' },
  rejected: { tone: 'danger', label: 'Not accepted' },
  expired: { tone: 'neutral', label: 'No answer' },
} as const;

/** The orders this phone sent, and what became of them. Never what else is on the table's bill. */
function SentList({ requests, timezone }: { requests: PublicTableRequest[]; timezone: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sent from this phone</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2 text-body" aria-label="Sent from this phone" aria-live="polite">
          {requests.map((r, i) => (
            <li
              key={`${r.sentAt}-${i}`}
              data-testid="sent"
              className="flex items-start justify-between gap-1"
            >
              <span className="min-w-0">
                <strong className="font-semibold tabular-nums">
                  {minuteLabel(localNow(timezone, new Date(r.sentAt)).minute)} ·{' '}
                  {formatMinor(r.totalMinor)}
                </strong>
                <span className="block text-body-sm text-muted-foreground">
                  {r.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ')}
                  {r.rejectReason ? ` · “${r.rejectReason}”` : ''}
                  {r.status === 'expired' ? ' · Please call a waiter.' : ''}
                </span>
              </span>
              <StatusPill tone={LOOK[r.status].tone}>{LOOK[r.status].label}</StatusPill>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export { NoStorefront as ErrorBoundary };
