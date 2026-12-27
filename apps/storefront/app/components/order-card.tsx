import {
  GUEST_EMAIL_CONSENT,
  GUEST_PRIVACY_NOTICE,
  formatMinor,
  minuteLabel,
  type PublicMenu,
  type PublicStorefront,
  type Quote,
} from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@tably/ui';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFetcher, useNavigate } from 'react-router';
import { estimateLine, setQuantity, type BasketLine } from '../lib/basket';
import { HumanCheck } from './human-check';
import { localNow } from '../lib/hours';

type QuoteAnswer = { quote: Quote; error?: undefined } | { quote?: undefined; error: string };
type CheckoutAnswer =
  { placed: { token: string }; error?: undefined } | { placed?: undefined; error: string };

function slotLabel(store: PublicStorefront, slot: Quote['slots'][number]) {
  const today = localNow(store.timezone).date;
  return `${slot.date === today ? 'Today' : 'Tomorrow'}, ${minuteLabel(slot.minute)}`;
}

/**
 * "Your order" (design `store-menu`): the basket, priced by the server whenever it changes (a quote: tax per line,
 * totals, pickup slots), then checkout with a name and phone number (pay at pickup, plan §0; design `store-checkout`
 * without the card fields). The server prices the order again; the browser only sends ids and quantities.
 */
export function OrderCard({
  store,
  menu,
  lines,
  update,
  humanSiteKey,
}: {
  store: PublicStorefront;
  menu: PublicMenu;
  lines: readonly BasketLine[];
  update: (change: (lines: BasketLine[]) => BasketLine[]) => void;
  /** Cloudflare Turnstile's site key, or null where the API runs its fake check. */
  humanSiteKey: string | null;
}) {
  const fetcher = useFetcher<QuoteAnswer>();
  const [pickupAt, setPickupAt] = useState<string | null>(null);
  const request = JSON.stringify({ lines, pickupAt });
  const { submit } = fetcher;
  // As text: the page is loaded again after each quote, and the same menu must not ask for another one.
  const menuNow = useMemo(() => JSON.stringify(menu), [menu]);
  useEffect(() => {
    const body = JSON.parse(request) as { lines: BasketLine[] };
    if (body.lines.length > 0)
      void submit(request, { method: 'post', encType: 'application/json' });
    // Priced again when the menu changes too: an item in the basket may have sold out meanwhile.
  }, [request, submit, menuNow]);

  const answer = lines.length > 0 ? fetcher.data : undefined;
  const quote = answer?.quote;
  // The answer to an older basket is not shown as this one's.
  const current =
    quote && quote.lines.length + quote.problems.length === lines.length ? quote : undefined;
  const problemAt = new Map(current?.problems.map((p) => [p.index, p.message]));
  const estimate = lines.reduce((s, l) => s + (estimateLine(menu, l) ?? 0), 0);
  const busy = fetcher.state !== 'idle';

  // Checkout: one idempotency key per order as sent, so a double click or a retry gives the same order, and a changed
  // order gets a new key.
  const [checkingOut, setCheckingOut] = useState(false);
  const placing = useFetcher<CheckoutAnswer>();
  const sent = useRef<{ key: string; body: string } | null>(null);
  const navigate = useNavigate();
  const placed = placing.data?.placed;
  const [humanToken, setHumanToken] = useState<string | null>(null);
  // The answer arrives before the router has refreshed this page after it. Leaving during that refresh can end on the
  // order's address with this page still shown (an empty basket, no confirmation), so wait until both are done.
  const settled = placing.state === 'idle' && !busy;
  useEffect(() => {
    if (!placed || !settled) return;
    update(() => []);
    void navigate(`/${store.slug}/orders/${placed.token}`);
  }, [placed, settled, navigate, store.slug, update]);
  const placeOrder = (form: HTMLFormElement) => {
    const f = new FormData(form);
    const details = {
      lines,
      pickupAt: current?.pickupAt,
      name: String(f.get('name') ?? ''),
      phone: String(f.get('phone') ?? ''),
      note: String(f.get('note') ?? '') || null,
      email: String(f.get('email') ?? '').trim() || null,
    };
    const body = JSON.stringify(details);
    if (!sent.current || sent.current.body !== body)
      sent.current = { key: crypto.randomUUID(), body };
    // The human check's token is not part of the order: a retry of the same order keeps its key.
    void placing.submit(
      JSON.stringify({
        intent: 'checkout',
        idempotencyKey: sent.current.key,
        ...details,
        ...(humanToken ? { humanToken } : {}),
      }),
      { method: 'post', encType: 'application/json' },
    );
  };
  const canCheckout =
    store.orderingOpen && !!current && current.problems.length === 0 && !!current.pickupAt;

  return (
    <Card className="sticky top-3">
      <CardHeader>
        <CardTitle>Your order</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1.5 text-body">
        {!store.orderingOpen ? (
          <p role="status" className="rounded-md bg-warning-soft px-1.5 py-1">
            {store.closedReason === 'offline'
              ? `The restaurant can't receive online orders right now: its system is offline. Try again later${store.phone ? `, or call ${store.phone}` : ''}.`
              : store.closedReason === 'unavailable'
                ? `Online ordering isn't available here right now${store.phone ? `: call ${store.phone} to order` : ''}.`
                : 'Online ordering is paused at this restaurant right now.'}
          </p>
        ) : null}
        {lines.length === 0 ? (
          <p className="text-muted-foreground">Choose something from the menu.</p>
        ) : (
          <ul className="grid gap-1" aria-label="Basket">
            {lines.map((l, i) => {
              const item = menu.categories
                .flatMap((c) => c.items)
                .find((x) => x.id === l.menuItemId);
              const priced = current?.lines.find((x) => x.index === i);
              const amount = priced?.netMinor ?? estimateLine(menu, l);
              const options = priced?.modifiers.map((m) => m.name) ?? [];
              return (
                <li key={i} className="grid gap-0.5" data-testid="basket-line">
                  <div className="flex items-start justify-between gap-1">
                    <span>
                      {l.quantity} × {priced?.name ?? item?.name ?? 'Item no longer on the menu'}
                    </span>
                    <span className="tabular-nums">
                      {amount === null ? '–' : formatMinor(amount)}
                    </span>
                  </div>
                  {options.length > 0 || l.note ? (
                    <span className="text-body-sm text-muted-foreground">
                      {[...options, l.note ? `“${l.note}”` : null].filter(Boolean).join(' · ')}
                    </span>
                  ) : null}
                  {problemAt.has(i) ? (
                    <span role="alert" className="text-body-sm text-danger">
                      {problemAt.get(i)}
                    </span>
                  ) : null}
                  <div className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`One fewer ${item?.name ?? 'item'}`}
                      onClick={() => update((now) => setQuantity(now, i, l.quantity - 1))}
                    >
                      <Minus aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`One more ${item?.name ?? 'item'}`}
                      onClick={() => update((now) => setQuantity(now, i, l.quantity + 1))}
                    >
                      <Plus aria-hidden />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {lines.length > 0 ? (
          <dl className="grid grid-cols-[1fr_auto] gap-x-1 gap-y-0.5 border-t border-border pt-1.5">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd className="text-right tabular-nums" data-testid="subtotal">
              {formatMinor(current?.subtotalMinor ?? estimate)}
            </dd>
            <dt className="text-muted-foreground">Tax</dt>
            <dd className="text-right tabular-nums" data-testid="tax">
              {current ? formatMinor(current.taxMinor) : '–'}
            </dd>
            <dt className="font-semibold">Total</dt>
            <dd className="text-right font-semibold tabular-nums" data-testid="total">
              {current ? formatMinor(current.totalMinor) : '–'}
            </dd>
          </dl>
        ) : null}
        {answer?.error ? (
          <p role="alert" className="text-body-sm text-danger">
            {answer.error}
          </p>
        ) : null}
        {current ? (
          <label className="grid gap-0.5">
            <span className="font-medium">Pickup</span>
            {current.slots.length === 0 ? (
              <span className="text-muted-foreground">No pickup times left today or tomorrow.</span>
            ) : (
              <select
                value={current.pickupAt ?? ''}
                onChange={(e) => setPickupAt(e.target.value)}
                className="h-5 rounded-md border border-border bg-surface px-1.5"
              >
                {current.slots.map((s) => (
                  <option key={s.startsAt} value={s.startsAt}>
                    {slotLabel(store, s)}
                  </option>
                ))}
              </select>
            )}
            {current.pickupMoved ? (
              <span role="status" className="text-body-sm text-warning">
                That time is no longer free: we picked the earliest one.
              </span>
            ) : null}
          </label>
        ) : null}
        {checkingOut && canCheckout ? (
          <form
            className="grid gap-1.5 border-t border-border pt-1.5"
            aria-label="Checkout"
            onSubmit={(e) => {
              e.preventDefault();
              placeOrder(e.currentTarget);
            }}
          >
            <label className="grid gap-0.5">
              <span className="font-medium">First name</span>
              <input
                name="name"
                required
                maxLength={60}
                autoComplete="given-name"
                className="h-5 rounded-md border border-border bg-surface px-1.5"
              />
            </label>
            <label className="grid gap-0.5">
              <span className="font-medium">Phone</span>
              <input
                name="phone"
                required
                type="tel"
                maxLength={30}
                autoComplete="tel"
                placeholder="(212) 555-0100"
                className="h-5 rounded-md border border-border bg-surface px-1.5"
              />
            </label>
            <label className="grid gap-0.5">
              <span className="font-medium">E-mail</span>
              <input
                name="email"
                type="email"
                maxLength={254}
                autoComplete="email"
                placeholder="Optional"
                aria-describedby="email-consent"
                className="h-5 rounded-md border border-border bg-surface px-1.5"
              />
              <span id="email-consent" className="text-body-sm text-muted-foreground">
                {GUEST_EMAIL_CONSENT}
              </span>
            </label>
            <label className="grid gap-0.5">
              <span className="font-medium">Note for the kitchen</span>
              <input
                name="note"
                maxLength={200}
                placeholder="Optional"
                className="h-5 rounded-md border border-border bg-surface px-1.5"
              />
            </label>
            <HumanCheck
              siteKey={humanSiteKey}
              onToken={setHumanToken}
              resetKey={placing.data?.error ? placing.data : null}
            />
            {placing.data?.error ? (
              <p role="alert" className="text-body-sm text-danger">
                {placing.data.error}
              </p>
            ) : null}
            <Button
              type="submit"
              size="lg"
              disabled={placing.state !== 'idle' || busy || !!placed || !humanToken}
            >
              {placing.state !== 'idle' || placed
                ? 'Placing your order…'
                : `Place order · ${formatMinor(current.totalMinor)}`}
            </Button>
            <p className="text-body-sm text-muted-foreground">
              You pay when you pick it up. The restaurant confirms your order before it starts
              cooking.
            </p>
            <p data-testid="privacy-notice" className="text-body-sm text-muted-foreground">
              {GUEST_PRIVACY_NOTICE}
            </p>
          </form>
        ) : (
          <>
            <Button
              type="button"
              size="lg"
              disabled={!canCheckout || busy}
              onClick={() => setCheckingOut(true)}
            >
              {busy ? 'Updating…' : 'Checkout'}
            </Button>
            <p className="text-body-sm text-muted-foreground">
              Pay at pickup. Prices are before tax; tax is added at checkout.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
