import { journalSourceLabel } from '@tably/domain';
import {
  Button,
  Card,
  Input,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Search } from 'lucide-react';
import { Form, Link, useSearchParams } from 'react-router';
import { FinanceBar } from '../components/finance-bar';
import { useQueryLink } from '../components/sales-report-bar';
import { sourceTone } from '../lib/finance';
import { loadJournal } from '../lib/finance.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-journal';

export const meta: Route.MetaFunction = () => [{ title: 'Journal · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Journal' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadJournal(request, context);
}

export default function JournalPage({ loaderData }: Route.ComponentProps) {
  const { journal: j, range, locationId, choices, search } = loaderData;
  const [params] = useSearchParams();
  const link = useQueryLink();
  const first = j.total === 0 ? 0 : j.offset + 1;
  const last = j.offset + j.entries.length;
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Journal"
        locationId={locationId}
        choices={choices}
        exportPath="/finance/export/journal"
        range={{ range, from: j.from, to: j.to }}
        actions={
          <Form method="get" role="search" className="relative">
            {[...params].map(([k, v]) =>
              k === 'q' || k === 'offset' ? null : (
                <input key={k} type="hidden" name={k} value={v} />
              ),
            )}
            <Search
              aria-hidden
              className="pointer-events-none absolute left-1.5 top-1/2 size-2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              name="q"
              aria-label="Search entries"
              placeholder="Search descriptions or JE-…"
              defaultValue={search}
              className="w-[280px] pl-4.5"
            />
          </Form>
        }
        aside={
          <p className="text-body-lg text-muted-foreground">
            {daysLabel(j.from, j.to)} · {j.total} {j.total === 1 ? 'entry' : 'entries'}
            {search ? ` matching “${search}”` : ''}
          </p>
        }
      />
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Entry</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Location</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {j.entries.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                  No entries {search ? 'match this search' : 'on these days'}.
                </TableCell>
              </TableRow>
            ) : null}
            {j.entries.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="whitespace-nowrap">{day(e.entryDate)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <Link to={`/finance/journal/${e.id}`} className="font-medium hover:underline">
                    {e.ref}
                  </Link>
                </TableCell>
                <TableCell>
                  <StatusPill tone={sourceTone(e.sourceType)}>
                    {e.reversesEntryId ? 'Reversal' : journalSourceLabel(e.sourceType)}
                  </StatusPill>
                </TableCell>
                <TableCell>{e.description}</TableCell>
                <TableCell>{e.locationName ?? '–'}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(e.totalMinor)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {j.total > j.limit ? (
        <div className="flex items-center justify-end gap-2">
          <p className="text-body text-muted-foreground">
            {first}–{last} of {j.total}
          </p>
          {j.offset > 0 ? (
            <Button asChild variant="outline" size="sm">
              <Link to={link({ offset: String(Math.max(0, j.offset - j.limit)) })}>Newer</Link>
            </Button>
          ) : null}
          {last < j.total ? (
            <Button asChild variant="outline" size="sm">
              <Link to={link({ offset: String(last) })}>Older</Link>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
