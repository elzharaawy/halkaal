import type { StorefrontSettings, TablePlan } from '@tably/domain';
import { Button, Card, cn, QrCode } from '@tably/ui';
import { ExternalLink, Info, Printer } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { storefrontUrl } from '../lib/env.server';
import { codeCards } from '../lib/qr';
import { loadVenue } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/qr-codes';

export const meta: Route.MetaFunction = () => [{ title: 'QR codes · Tably HQ' }];
export const handle: PageHandle = { section: 'Operations', title: 'QR codes' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await loadVenue(request, context);
  const [settings, plan] = await Promise.all([
    apiOrThrow<StorefrontSettings>(context, `/locations/${venue.id}/storefront`),
    apiOrThrow<TablePlan>(context, `/locations/${venue.id}/tables`),
  ]);
  const { storefront } = settings;
  const names = new Intl.Collator('en-US', { numeric: true });
  const tables = plan.tables.toSorted(
    (a, b) => names.compare(a.area, b.area) || names.compare(a.name, b.name),
  );
  return {
    venue,
    name: storefront?.displayName ?? settings.locationName,
    published: storefront?.published ?? false,
    areas: [...new Set(tables.map((t) => t.area))],
    cards: storefront
      ? codeCards(
          storefrontUrl,
          { slug: storefront.slug, locationName: settings.locationName },
          tables,
        ).map((c) => ({ ...c, area: tables.find((t) => t.id === c.key)?.area ?? null }))
      : [],
  };
}

/** QR codes that open the online menu: the location's (pickup orders too) and one per table (the menu only). */
export default function QrCodesPage({ loaderData }: Route.ComponentProps) {
  const { venue, name, published, areas, cards } = loaderData;
  // What to print: everything, the location's code, or one area's tables.
  const [show, setShow] = useState<string>('all');
  const shown = cards.filter(
    (c) => show === 'all' || (show === 'location' ? c.area === null : `area:${c.area}` === show),
  );
  const chip = (value: string, label: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={show === value}
      onClick={() => setShow(value)}
      className={cn(
        'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        show === value
          ? 'border-primary bg-primary-soft text-primary'
          : 'bg-surface hover:bg-muted',
      )}
    >
      {label}
    </button>
  );
  return (
    <>
      <div className="grid gap-3 print:hidden">
        <PageHeader
          description="Guests scan one to open the online menu. A table's code shows the menu only: ordering from the table is not available yet."
          actions={
            <Button disabled={shown.length === 0} onClick={() => window.print()}>
              <Printer aria-hidden /> Print {shown.length} code{shown.length === 1 ? '' : 's'}
            </Button>
          }
        />
        {!published ? (
          <p
            role="status"
            className="flex items-center gap-1 rounded-md bg-warning-soft px-2 py-1 text-body"
          >
            <Info className="size-2.5 shrink-0 text-warning" aria-hidden />
            <span>
              {cards.length
                ? 'The storefront is not published, so these codes open nothing yet. '
                : 'Set up the storefront first: the codes open its address. '}
              <Link
                to={`/locations/${venue.id}/storefront`}
                className="font-medium text-primary underline-offset-2 hover:underline"
              >
                Open Storefront
              </Link>
            </span>
          </p>
        ) : null}
        {cards.length ? (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Codes to print">
            {chip('all', 'All')}
            {chip('location', 'Location')}
            {areas.map((a) => chip(`area:${a}`, a))}
          </div>
        ) : null}
        {cards.length ? (
          <p className="text-body-sm text-muted-foreground">
            The codes hold the storefront&rsquo;s address: print them again if you change it.
            Renaming a table keeps its code.
          </p>
        ) : null}
      </div>
      <ul
        aria-label="QR codes"
        className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2 print:grid-cols-3"
      >
        {shown.map((c) => (
          <li key={c.key} className="break-inside-avoid">
            <Card className="flex h-full flex-col items-center gap-1 p-2.5 text-center">
              <p className="text-body-sm text-muted-foreground">{name}</p>
              <h2 className="text-title font-semibold">{c.title}</h2>
              <QrCode text={c.url} label={`QR code: ${c.title}`} className="size-20" />
              <p className="text-body">{c.hint}</p>
              <a
                href={c.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-0.5 text-body-sm text-primary underline-offset-2 hover:underline print:hidden"
              >
                Open <ExternalLink className="size-2" aria-hidden />
                <span className="sr-only">the menu of {c.title}</span>
              </a>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}
