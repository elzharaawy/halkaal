import type { LiveShifts } from '@tably/domain';
import {
  Card,
  CardContent,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { WifiOff } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { useRevalidator } from 'react-router';
import { PageHeader } from '../components/bits';
import { Pager } from '../components/pager';
import { QuerySelect, RangeRow } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { signedMoney } from '../lib/reports';
import { loadShifts } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/shifts';

export const meta: Route.MetaFunction = () => [{ title: 'Live shifts · Tably HQ' }];
export const handle: PageHandle = { section: 'Operations', title: 'Live shifts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadShifts(request, context);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-body-sm text-muted-foreground">{label}</dt>
      <dd className="text-body-lg font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** Over or short against what was expected; exact reads as "Even". */
function Difference({ minor }: { minor: number }) {
  if (minor === 0) return <StatusPill tone="success">Even</StatusPill>;
  return (
    <StatusPill tone={minor < 0 ? 'danger' : 'warning'}>
      {signedMoney(minor)} {minor < 0 ? 'short' : 'over'}
    </StatusPill>
  );
}

function Venue({ venue: v }: { venue: LiveShifts['venues'][number] }) {
  const s = v.shift;
  return (
    <Card role="region" aria-label={v.name}>
      <CardContent className="grid gap-2 p-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-title-sm font-semibold">{v.name}</h3>
          {!s ? (
            <StatusPill tone="neutral">Drawer closed</StatusPill>
          ) : s.countedAt ? (
            <StatusPill tone="warning">Counted, not closed</StatusPill>
          ) : (
            <StatusPill tone="success">Open</StatusPill>
          )}
        </div>
        {s ? (
          <>
            <p className="text-body text-muted-foreground">
              {s.drawerName} · opened by {s.openedByName}, {timeIn(s.openedAt, v.timezone)}
            </p>
            <dl className="grid grid-cols-3 gap-2">
              <Fact label="Float">{formatMoney(s.openingFloatMinor)}</Fact>
              <Fact label="Cash sales">{formatMoney(s.cashSalesMinor ?? 0)}</Fact>
              <Fact label="Expected cash">{formatMoney(s.expectedMinor ?? 0)}</Fact>
            </dl>
            {s.countedMinor !== null ? (
              <p className="flex items-center gap-1 text-body">
                Counted {formatMoney(s.countedMinor)} by {s.countedByName}{' '}
                <Difference minor={s.differenceMinor ?? 0} />
              </p>
            ) : null}
          </>
        ) : (
          <p className="text-body text-muted-foreground">No drawer is open here.</p>
        )}
        {v.link === 'relay_offline' ? (
          <p role="status" className="flex items-center gap-1 text-body-sm text-warning">
            <WifiOff className="size-2 shrink-0" aria-hidden />
            Its Relay is offline: this is how things stood when it last reported.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export default function LiveShiftsPage({ loaderData }: Route.ComponentProps) {
  const { live, range, from, to, locationId, choices } = loaderData;
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const timer = window.setInterval(() => void revalidate(), 15_000);
    return () => window.clearInterval(timer);
  }, [revalidate]);
  // Open drawers first.
  const venues = live.venues.toSorted((a, b) => Number(!a.shift) - Number(!b.shift));
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Drawers are opened, counted and closed on the tablets. This page only looks."
        actions={
          choices.length > 1 ? (
            <QuerySelect
              id="shifts-location"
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
      <section aria-labelledby="now" className="grid gap-2">
        <h2 id="now" className="text-title-sm font-semibold">
          Now
        </h2>
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {venues.map((v) => (
            <Venue key={v.id} venue={v} />
          ))}
        </div>
      </section>
      <section aria-labelledby="past" className="grid gap-2">
        <h2 id="past" className="text-title-sm font-semibold">
          Past shifts
        </h2>
        <RangeRow range={range} from={from} to={to}>
          <p className="text-body text-muted-foreground">
            {live.total} closed · {formatMoney(live.overMinor)} over ·{' '}
            {formatMoney(live.shortMinor)} short
          </p>
        </RangeRow>
        <Card className="overflow-hidden p-0">
          <Table aria-label="Past shifts">
            <TableHeader>
              <TableRow>
                <TableHead>Location</TableHead>
                <TableHead>Opened</TableHead>
                <TableHead>Closed</TableHead>
                <TableHead className="text-right">Cash sales</TableHead>
                <TableHead className="text-right">Expected</TableHead>
                <TableHead className="text-right">Counted</TableHead>
                <TableHead>Difference</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {live.past.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                    No drawer was closed on these days.
                  </TableCell>
                </TableRow>
              ) : null}
              {live.past.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    {s.locationName}
                    <span className="block text-body-sm text-muted-foreground">{s.drawerName}</span>
                  </TableCell>
                  <TableCell>
                    {timeIn(s.openedAt, s.timezone)}
                    <span className="block text-body-sm text-muted-foreground">
                      {s.openedByName}
                    </span>
                  </TableCell>
                  <TableCell>
                    {timeIn(s.closedAt, s.timezone)}
                    <span className="block text-body-sm text-muted-foreground">
                      {s.closedByName ?? '–'}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(s.cashSalesMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(s.expectedMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(s.countedMinor)}
                  </TableCell>
                  <TableCell>
                    <Difference minor={s.differenceMinor} />
                    {s.closeApprovedByName ? (
                      <span className="block text-body-sm text-muted-foreground">
                        Approved by {s.closeApprovedByName}
                      </span>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <Pager list={live} shown={live.past.length} />
      </section>
    </div>
  );
}
