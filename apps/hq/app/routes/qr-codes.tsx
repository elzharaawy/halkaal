import type { StorefrontSettings, TableCodes, TablePlan } from '@tably/domain';
import {
  Button,
  Card,
  cn,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  QrCode,
} from '@tably/ui';
import { ExternalLink, Info, Printer } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { FormError, PageHeader, useDialogState, type ActionResult } from '../components/bits';
import { useClock } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import { storefrontUrl } from '../lib/env.server';
import { send, text } from '../lib/bank.server';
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
  const table: TableCodes = storefront?.tableOrders
    ? await apiOrThrow<TableCodes>(context, `/locations/${venue.id}/table-codes`)
    : { on: false, codes: [] };
  const names = new Intl.Collator('en-US', { numeric: true });
  const tables = plan.tables.toSorted(
    (a, b) => names.compare(a.area, b.area) || names.compare(a.name, b.name),
  );
  return {
    venue,
    name: storefront?.displayName ?? settings.locationName,
    taking: table.on,
    published: storefront?.published ?? false,
    areas: [...new Set(tables.map((t) => t.area))],
    cards: storefront
      ? codeCards(
          storefrontUrl,
          {
            slug: storefront.slug,
            locationName: settings.locationName,
            pickupOrders: storefront.pickupOrders,
          },
          tables,
          table,
        ).map((c) => {
          const made = table.codes.find((x) => x.tableId === c.key);
          return {
            ...c,
            area: tables.find((t) => t.id === c.key)?.area ?? null,
            made: made ? { at: made.madeAt, by: made.madeByName, renewed: made.renewed } : null,
          };
        })
      : [],
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const venue = await loadVenue(request, context);
  const tableId = text(form, 'tableId');
  return send(context, `/locations/${venue.id}/table-codes/renew`, tableId ? { tableId } : {});
}

/** Replaces one table's secret code, or every table's: the printed ones stop working at once. */
function RenewCodes({ table }: { table: { id: string; title: string } | null }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {table ? (
          <button
            type="button"
            aria-label={`Renew the code of ${table.title}`}
            className="text-primary underline-offset-2 hover:underline"
          >
            Renew
          </button>
        ) : (
          <Button variant="outline">Renew all table codes</Button>
        )}
      </ModalTrigger>
      <ModalContent
        title={table ? `Renew the code of ${table.title}` : 'Renew all table codes'}
        className="text-left"
      >
        <fetcher.Form method="post" className="grid gap-2">
          {table ? <input type="hidden" name="tableId" value={table.id} /> : null}
          <p className="text-body">
            {table
              ? 'The printed code stops working at once. Print the new one and put it on the table.'
              : 'Every printed table code stops working at once. Print the new ones and put them on the tables.'}
          </p>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {table ? 'Renew code' : 'Renew all codes'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** QR codes that open the online menu: the location's and one per table, which takes orders while HQ's switch is on. */
export default function QrCodesPage({ loaderData }: Route.ComponentProps) {
  const { venue, name, taking, published, areas, cards } = loaderData;
  const clock = useClock();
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
          description={
            taking
              ? "Guests scan one to open the menu. A table's code also takes orders: a waiter accepts each."
              : "Guests scan one to open the menu. A table's code shows the menu only: turn on Table orders under Storefront to take orders with it."
          }
          actions={
            <>
              {taking ? <RenewCodes table={null} /> : null}
              <Button disabled={shown.length === 0} onClick={() => window.print()}>
                <Printer aria-hidden /> Print {shown.length} code{shown.length === 1 ? '' : 's'}
              </Button>
            </>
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
        {taking ? (
          <p role="status" className="rounded-md bg-info-soft px-2 py-1 text-body">
            A table&rsquo;s code is secret. If orders come from outside, renew it and print it
            again: the old one stops at once.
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
              {c.made ? (
                <p className="flex gap-0.5 text-body-sm text-muted-foreground print:hidden">
                  <span title={`By ${c.made.by}`}>
                    {c.made.renewed ? 'Renewed' : 'Made'} {clock.date(c.made.at)}
                  </span>
                  <span aria-hidden>·</span>
                  <RenewCodes table={{ id: c.key, title: c.title }} />
                </p>
              ) : null}
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}
