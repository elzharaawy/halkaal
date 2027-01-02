import { dayLabel, formatMinor, invoiceTaxLabel, type PublicQuotation } from '@tably/domain';
import { Button, Card, CardContent, Input } from '@tably/ui';
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { data, useFetcher } from 'react-router';
import { publicApi } from '../lib/api.server';
import { guestAddress } from '../lib/guest.server';
import type { Route } from './+types/quotation';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * A quotation, from the secret in its address (docs/phase-9-plan.md §7.12, design `quotation-guest`): never cached, never
 * indexed, sent on in no referrer and hidden in logs. Unknown and withdrawn look the same.
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  const res = await publicApi<PublicQuotation>('/quotations/view', {
    method: 'POST',
    body: JSON.stringify({ token: params.token }),
    headers: guestAddress(request),
  });
  if (!res.data)
    throw data(null, {
      status: res.status === 404 || res.status === 400 ? 404 : 503,
      headers: NO_STORE,
    });
  return data({ quotation: res.data }, { headers: NO_STORE });
}

export async function action({ request, params }: Route.ActionArgs) {
  const form = await request.formData();
  const typed = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v.trim() : '';
  };
  const res = await publicApi<PublicQuotation>('/quotations/answer', {
    method: 'POST',
    // The token comes from the address, not from the page.
    body: JSON.stringify({
      token: params.token,
      answer: typed('answer') === 'yes' ? 'yes' : 'no',
      name: typed('name'),
      reason: typed('reason') || null,
    }),
    headers: guestAddress(request),
  });
  const error = res.data
    ? null
    : res.status === 429
      ? 'Too many tries: wait a few minutes'
      : [400, 409].includes(res.status)
        ? (res.error ?? 'Your answer could not be saved')
        : 'Your answer could not be saved right now: try again';
  return data({ error }, { headers: NO_STORE });
}

export function headers() {
  return { ...NO_STORE, 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
}

export function meta({ data: d }: Route.MetaArgs) {
  return [
    { title: d ? `Quotation · ${d.quotation.seller}` : 'Not found · Tably' },
    { name: 'robots', content: 'noindex' },
  ];
}

function Answer({ seller }: { seller: string }) {
  const fetcher = useFetcher<typeof action>();
  const [declining, setDeclining] = useState(false);
  const busy = fetcher.state !== 'idle';
  return (
    <Card>
      <CardContent className="pt-2">
        <fetcher.Form method="post" className="grid gap-1.5">
          <h2 className="text-title-sm font-semibold">Your answer</h2>
          <label className="grid gap-0.5 text-body font-medium">
            Your name
            <Input name="name" maxLength={80} autoComplete="name" required className="h-6" />
          </label>
          {declining ? (
            <>
              <label className="grid gap-0.5 text-body font-medium">
                Why not (optional)
                <Input name="reason" maxLength={300} autoComplete="off" className="h-6" />
              </label>
              {/* Keys: without them React makes the button just tapped into this one, and the tap sends it. */}
              <Button key="no" type="submit" name="answer" value="no" size="lg" disabled={busy}>
                Send my no
              </Button>
              <Button
                key="back"
                type="button"
                variant="outline"
                size="lg"
                disabled={busy}
                onClick={() => setDeclining(false)}
              >
                Back
              </Button>
            </>
          ) : (
            <>
              <Button key="yes" type="submit" name="answer" value="yes" size="lg" disabled={busy}>
                Yes, accept
              </Button>
              <Button
                key="decline"
                type="button"
                variant="outline"
                size="lg"
                disabled={busy}
                onClick={() => setDeclining(true)}
              >
                No, thank you
              </Button>
            </>
          )}
          {fetcher.data?.error ? (
            <p role="alert" className="text-body text-danger">
              {fetcher.data.error}
            </p>
          ) : null}
          <p className="text-body-sm text-muted-foreground">
            You pay nothing now. After a yes, {seller} sends you an invoice. We keep your name and
            the time of your answer.
          </p>
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

export default function QuotationPage({ loaderData }: Route.ComponentProps) {
  const { quotation: q } = loaderData;
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border bg-surface">
        <p className="mx-auto max-w-90 px-3 py-2 text-xl font-semibold">{q.seller}</p>
      </header>
      <main className="mx-auto grid max-w-90 gap-2 px-3 py-3">
        {q.state === 'replaced' ? (
          <Card>
            <CardContent className="grid gap-0.5 pt-2">
              <h1 className="text-title-sm font-semibold">There is a newer version</h1>
              <p role="status" className="text-body">
                {q.number} was changed. Use the newest link from {q.seller}, or ask them for it.
              </p>
            </CardContent>
          </Card>
        ) : (
          <>
            <Card>
              <CardContent className="grid gap-0.5 pt-2">
                <p className="text-body-sm text-muted-foreground">
                  {q.number} for {q.customer}
                </p>
                <h1 className="text-2xl font-semibold">{q.title}</h1>
                <p className="text-body-sm">Prices hold until {dayLabel(q.lastDay)}.</p>
              </CardContent>
            </Card>
            {q.state === 'waiting' ? null : (
              <Card>
                <CardContent className="flex items-start gap-1 pt-2">
                  {q.state === 'accepted' ? (
                    <Check aria-hidden className="size-3 text-success" />
                  ) : (
                    <X aria-hidden className="size-3 text-muted-foreground" />
                  )}
                  <p role="status" data-testid="quotation-status" className="text-body">
                    {q.state === 'accepted'
                      ? `${q.answeredBy ?? 'You'} said yes. ${q.seller} sends you an invoice; there is nothing to pay now.`
                      : q.state === 'declined'
                        ? `${q.answeredBy ?? 'You'} said no. Changed your mind? Ask ${q.seller} for a new quotation.`
                        : `The last day was ${dayLabel(q.lastDay)}. Ask ${q.seller} for a new quotation.`}
                  </p>
                </CardContent>
              </Card>
            )}
            <Card>
              <CardContent className="grid gap-1.5 pt-2">
                <ul className="grid gap-1.5" aria-label="What it is for">
                  {q.lines.map((l, i) => (
                    <li key={i} className="flex justify-between gap-2">
                      <span className="min-w-0 break-words font-medium">
                        {l.description}
                        <span className="block text-body-sm font-normal text-muted-foreground">
                          {[
                            l.qtyMilli === 1_000
                              ? null
                              : `${l.qtyMilli / 1_000} × ${formatMinor(l.unitPriceMinor)}`,
                            l.discountMinor ? `Discount ${formatMinor(l.discountMinor)}` : null,
                            l.taxed ? null : 'No sales tax',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <span className="tabular-nums">{formatMinor(l.netMinor)}</span>
                    </li>
                  ))}
                </ul>
                <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 border-t border-border pt-1.5 tabular-nums">
                  {q.taxes
                    .filter((t) => t.taxMinor !== 0)
                    .map((t, i) => (
                      <div key={i} className="contents">
                        <dt className="text-muted-foreground">{invoiceTaxLabel(t)}</dt>
                        <dd className="text-right">{formatMinor(t.taxMinor)}</dd>
                      </div>
                    ))}
                  <dt className="font-semibold">Total</dt>
                  <dd className="text-right font-semibold" data-testid="quotation-total">
                    {formatMinor(q.totalMinor)}
                  </dd>
                </dl>
                {q.note ? <p className="whitespace-pre-line text-body">{q.note}</p> : null}
              </CardContent>
            </Card>
            {q.state === 'waiting' ? <Answer seller={q.seller} /> : null}
            {q.address ? (
              <p className="whitespace-pre-line text-center text-body-sm text-muted-foreground">
                {q.address}
              </p>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-90 flex-col items-center justify-center gap-2 p-3 text-center">
      <h1 className="text-2xl font-semibold">We couldn’t find that quotation</h1>
      <p className="text-muted-foreground">
        The link may be old, or it was withdrawn. Ask whoever sent it to you.
      </p>
    </main>
  );
}
