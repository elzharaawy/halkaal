import { journalSourceLabel, type JournalEntryDetail } from '@tably/domain';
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
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader } from '../components/bits';
import { side, sourcePath, sourceTone } from '../lib/finance';
import { apiOrThrow } from '../lib/api.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-entry';

export const meta: Route.MetaFunction = ({ data }) => [
  { title: `${data?.detail.entry.ref ?? 'Journal entry'} · Tably HQ` },
];
export const handle: PageHandle = {
  section: 'Finance · Journal',
  title: 'Journal entry',
  titleFrom: (d) => (d as { detail?: JournalEntryDetail } | undefined)?.detail?.entry.ref ?? null,
};

export async function loader({ params, context }: Route.LoaderArgs) {
  const detail = await apiOrThrow<JournalEntryDetail>(context, `/journal-entries/${params.id}`);
  return { detail };
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <dt className="text-body text-muted-foreground">{label}</dt>
      <dd className="text-right text-body">{children}</dd>
    </div>
  );
}

export default function JournalEntryPage({ loaderData }: Route.ComponentProps) {
  const d = loaderData.detail;
  const e = d.entry;
  const path = sourcePath(d);
  const debits = d.lines.reduce((s, l) => s + l.debitMinor, 0);
  const credits = d.lines.reduce((s, l) => s + l.creditMinor, 0);
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`${e.description} · posted to the ledger and cannot be edited, only reversed`}
        actions={
          <Link
            to="/finance/journal"
            className="flex items-center gap-0.5 text-body text-primary hover:underline"
          >
            <ArrowLeft aria-hidden className="size-2" /> Journal
          </Link>
        }
      />
      <div className="grid items-start gap-3 lg:grid-cols-[1fr_360px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account</TableHead>
                <TableHead>Memo</TableHead>
                <TableHead className="text-right">Debit</TableHead>
                <TableHead className="text-right">Credit</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.lines.map((l) => (
                <TableRow key={l.lineNo}>
                  <TableCell>
                    <Link
                      to={`/finance/ledger?account=${l.accountId}&range=custom&from=${e.entryDate}&to=${e.entryDate}`}
                      className="hover:underline"
                    >
                      <span className="tabular-nums">{l.code}</span> {l.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{l.memo ?? ''}</TableCell>
                  <TableCell className="text-right tabular-nums">{side(l.debitMinor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{side(l.creditMinor)}</TableCell>
                </TableRow>
              ))}
              <TableRow className="font-semibold">
                <TableCell>Totals</TableCell>
                <TableCell />
                <TableCell className="text-right tabular-nums">{formatMoney(debits)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(credits)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Card>
        <Card>
          <CardContent className="grid gap-1 pt-2">
            <p className="text-title-sm font-semibold">{e.ref}</p>
            <dl className="divide-y divide-border">
              <Fact label="Date">{day(e.entryDate)}</Fact>
              <Fact label="Source">
                <StatusPill tone={sourceTone(e.sourceType)}>
                  {journalSourceLabel(e.sourceType)}
                </StatusPill>
              </Fact>
              {d.source && (path || d.source.label !== journalSourceLabel(e.sourceType)) ? (
                <Fact label="From">
                  {path ? (
                    <Link to={path} className="text-primary hover:underline">
                      {d.source.label}
                    </Link>
                  ) : (
                    d.source.label
                  )}
                </Fact>
              ) : null}
              <Fact label="Location">{e.locationName ?? 'Whole business'}</Fact>
              <Fact label="Posted">
                {new Date(e.postedAt).toLocaleString('en-US', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </Fact>
              {d.reverses ? (
                <Fact label="Reverses">
                  <Link
                    to={`/finance/journal/${d.reverses.id}`}
                    className="text-primary hover:underline"
                  >
                    {d.reverses.ref}
                  </Link>
                </Fact>
              ) : null}
              {d.reversedBy.map((r) => (
                <Fact key={r.id} label="Reversed by">
                  <Link to={`/finance/journal/${r.id}`} className="text-primary hover:underline">
                    {r.ref}
                  </Link>{' '}
                  on {day(r.entryDate)}
                </Fact>
              ))}
            </dl>
            <p
              className={
                debits === credits
                  ? 'rounded-md bg-success-soft px-1.5 py-1 text-body text-success'
                  : 'rounded-md bg-danger-soft px-1.5 py-1 text-body text-danger'
              }
            >
              {debits === credits
                ? `Balanced: debits equal credits, ${formatMoney(debits)}.`
                : `Out of balance by ${formatMoney(Math.abs(debits - credits))}.`}
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
