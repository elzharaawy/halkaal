import {
  CANCEL_LABEL,
  journalEntryLabel,
  MANUAL_STATUS_LABEL,
  type ManualEntryList,
} from '@tably/domain';
import {
  Button,
  Card,
  Input,
  StatusPill,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Plus, Search } from 'lucide-react';
import { Form, Link, useNavigate, useSearchParams } from 'react-router';
import { usePermissions } from '../components/bits';
import { FinanceBar } from '../components/finance-bar';
import { apiOrThrow } from '../lib/api.server';
import { Pager } from '../components/pager';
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
  const data = await loadJournal(request, context);
  // Manual entries still open (drafts, and those left waiting for approval) are not in the books yet.
  const { entries } = await apiOrThrow<ManualEntryList>(
    context,
    `/businesses/${data.businessId}/manual-entries`,
  );
  const open = entries.filter((e) => e.status === 'draft' || e.status === 'pending');
  return { ...data, open };
}

export default function JournalPage({ loaderData }: Route.ComponentProps) {
  const { journal: j, range, locationId, choices, search, open, showCancelled } = loaderData;
  const permissions = usePermissions();
  const canManage = permissions.includes('finance:manage');
  const canTransfer = permissions.includes('finance:transfer');
  const [params] = useSearchParams();
  const link = useQueryLink();
  const navigate = useNavigate();
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Journal"
        locationId={locationId}
        choices={choices}
        exported={{ path: '/finance/export/journal', report: null }}
        range={{ range, from: j.from, to: j.to }}
        actions={
          <div className="flex items-center gap-1">
            {canTransfer ? (
              <Button asChild variant="outline">
                <Link to="/finance/transfer">Transfer balances</Link>
              </Button>
            ) : null}
            {canManage ? (
              <Button asChild>
                <Link to="/finance/journal/new">
                  <Plus aria-hidden /> New journal
                </Link>
              </Button>
            ) : null}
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
          </div>
        }
        aside={
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-body-lg text-muted-foreground">
              {daysLabel(j.from, j.to)} · {j.total} {j.total === 1 ? 'entry' : 'entries'}
              {search ? ` matching “${search}”` : ''}
              {j.cancelledHidden ? ` · ${j.cancelledHidden} cancelled not shown` : ''}
            </p>
            <label className="flex items-center gap-1 text-body">
              <Switch
                aria-label="Show cancelled entries"
                checked={showCancelled}
                onCheckedChange={(on) =>
                  void navigate(link({ cancelled: on ? '1' : null, offset: null }))
                }
              />
              Show cancelled entries
            </label>
          </div>
        }
      />
      {open.length > 0 ? (
        <Card className="overflow-hidden p-0">
          <p className="px-2 pt-2 text-title-sm font-semibold">Not posted yet</p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Typed by</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {open.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="whitespace-nowrap">{day(m.entryDate)}</TableCell>
                  <TableCell>
                    <StatusPill tone={m.status === 'pending' ? 'warning' : 'neutral'}>
                      {MANUAL_STATUS_LABEL[m.status]}
                    </StatusPill>
                  </TableCell>
                  <TableCell>
                    <Link to={`/finance/manual/${m.id}`} className="font-medium hover:underline">
                      {m.description}
                    </Link>
                  </TableCell>
                  <TableCell>{m.requestedByName}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(Math.max(m.debitMinor, m.creditMinor))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
      <Card className="overflow-hidden p-0">
        <Table aria-label="Journal entries">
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
                    {e.reversesEntryId ? 'Reversal' : journalEntryLabel(e)}
                  </StatusPill>
                  {e.cancelled ? (
                    <StatusPill className="ml-0.5">{CANCEL_LABEL[e.cancelled]}</StatusPill>
                  ) : null}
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
      <Pager list={j} shown={j.entries.length} />
    </div>
  );
}
