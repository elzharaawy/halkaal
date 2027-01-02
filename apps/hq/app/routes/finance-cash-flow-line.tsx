import { journalEntryLabel } from '@tably/domain';
import {
  Card,
  CardHeader,
  CardTitle,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import { Pager } from '../components/pager';
import { sourceTone } from '../lib/finance';
import { loadCashFlowLine } from '../lib/finance.server';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-cash-flow-line';

type Data = Route.ComponentProps['loaderData'];

export const meta: Route.MetaFunction = () => [{ title: 'Cash flow entries · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Finance · Cash flow',
  title: 'Entries',
  titleFrom: (d) => (d as Data | undefined)?.report?.line.label ?? null,
};

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadCashFlowLine(request, context);
}

export default function CashFlowLinePage({ loaderData }: Route.ComponentProps) {
  const { report: r, locationName } = loaderData;
  const [params] = useSearchParams();
  const canOpen = usePermissions().includes('finance:view');
  const back = new URLSearchParams(params);
  back.delete('line');
  back.delete('offset');
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`${daysLabel(r.from, r.to)} · ${locationName ?? 'all locations'}`}
        actions={
          <Link
            to={`/finance/cash-flow?${back.toString()}`}
            className="flex items-center gap-0.5 text-body text-primary hover:underline"
          >
            <ArrowLeft aria-hidden className="size-2" /> Cash flow
          </Link>
        }
      />
      <div className="grid gap-2 md:grid-cols-4">
        <StatTile
          label={r.line.label}
          value={money(r.totalMinor)}
          detail={`${r.total} ${r.total === 1 ? 'entry' : 'entries'}`}
        />
      </div>
      <Card role="region" aria-label="Entries" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Entries</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            What each one did to cash on this line, and to all cash.
          </p>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>Entry</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Location</TableHead>
              <TableHead className="text-right">This line</TableHead>
              <TableHead className="text-right">All cash</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.entries.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  No entries on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.entries.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="whitespace-nowrap">{day(e.entryDate)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {canOpen ? (
                    <Link to={`/finance/journal/${e.id}`} className="font-medium hover:underline">
                      {e.ref}
                    </Link>
                  ) : (
                    e.ref
                  )}
                </TableCell>
                <TableCell>
                  <StatusPill tone={sourceTone(e.sourceType)}>{journalEntryLabel(e)}</StatusPill>
                </TableCell>
                <TableCell>{e.description}</TableCell>
                <TableCell>{e.locationName ?? '–'}</TableCell>
                <TableCell className="text-right tabular-nums">{money(e.amountMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(e.cashMinor)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Pager list={r} shown={r.entries.length} />
    </div>
  );
}
