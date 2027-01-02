import {
  ASSET_KIND_LABEL,
  ASSET_STATUS_LABEL,
  JOURNAL_SOURCE_LABEL,
  monthDays,
  monthLabel,
  type AssetLine,
  type AssetRegister,
} from '@tably/domain';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  cn,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Form, Link, useSearchParams } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import { BooksCheck } from '../components/books-check';
import { ExportMenu } from '../components/export-menu';
import { selectClass } from '../components/po-form';
import { QuerySelect } from '../components/sales-report-bar';
import { loadAssetRegister } from '../lib/assets.server';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/fixed-assets';

export const meta: Route.MetaFunction = () => [{ title: 'Fixed assets · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Fixed assets' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadAssetRegister(request, context);
}

const count = (n: number) => `${n} asset${n === 1 ? '' : 's'}`;

function Waiting({
  lines,
  account,
  canManage,
}: {
  lines: AssetLine[];
  account: string;
  canManage: boolean;
}) {
  return (
    <Card role="region" aria-label="Not in the register yet" className="overflow-hidden">
      <CardHeader className="border-b">
        <CardTitle>Not in the register yet</CardTitle>
        <p className="text-body-sm text-muted-foreground">
          These are on account {account}, but no asset stands for them. Nothing is posted when you
          add them.
        </p>
      </CardHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead>What</TableHead>
            <TableHead>From</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            {canManage ? (
              <TableHead>
                <span className="sr-only">Add</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((l) => (
            <TableRow key={l.lineId}>
              <TableCell className="whitespace-nowrap">{day(l.day)}</TableCell>
              <TableCell className="font-medium">{l.description}</TableCell>
              <TableCell>
                <Link
                  to={l.billId ? `/purchasing/bills/${l.billId}` : `/finance/journal/${l.entryId}`}
                  className="text-primary hover:underline"
                >
                  {JOURNAL_SOURCE_LABEL[l.source]}
                </Link>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {money(l.leftMinor)}
                {l.leftMinor < l.amountMinor ? (
                  <div className="text-body-sm text-muted-foreground">
                    left of {money(l.amountMinor)}
                  </div>
                ) : null}
              </TableCell>
              {canManage ? (
                <TableCell className="text-right">
                  <Button asChild size="sm" variant="outline">
                    <Link to={`/finance/assets/new?line=${l.lineId}`}>Add it…</Link>
                  </Button>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

function Closed({ rows }: { rows: AssetRegister['closed'] }) {
  return (
    <details>
      <summary className="cursor-pointer text-body-lg text-primary hover:underline">
        Sold, scrapped and undone ({rows.length})
      </summary>
      <Card className="mt-2 overflow-hidden">
        <Table aria-label="Sold, scrapped and undone">
          <TableHeader>
            <TableRow>
              <TableHead>Asset</TableHead>
              <TableHead>Venue</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Day</TableHead>
              <TableHead className="text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell>
                  <Link to={`/finance/assets/${r.id}`} className="text-primary hover:underline">
                    {r.name}
                  </Link>
                </TableCell>
                <TableCell>{r.locationName}</TableCell>
                <TableCell>{ASSET_STATUS_LABEL[r.status]}</TableCell>
                <TableCell>{r.closedOn ? day(r.closedOn) : '–'}</TableCell>
                <TableCell className="text-right tabular-nums">{money(r.boughtMinor)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </details>
  );
}

export default function FixedAssetsPage({ loaderData }: Route.ComponentProps) {
  const { register: r, locationId, choices } = loaderData;
  const [params] = useSearchParams();
  const canManage = usePermissions().includes('assets:manage');
  const { cost, lost } = r.accounts;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            <ExportMenu
              path="/finance/export/assets"
              query={params.toString()}
              report={null}
              locationId={locationId}
            />
            {canManage ? (
              <Button asChild>
                <Link to="/finance/assets/new">Add an asset…</Link>
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-1">
        <Form method="get" className="flex items-center gap-1">
          {[...params].map(([k, v]) =>
            k === 'asOf' ? null : <input key={k} type="hidden" name={k} value={v} />,
          )}
          <label htmlFor="assets-as-of" className="text-body text-muted-foreground">
            As of
          </label>
          <input
            key={r.asOf}
            id="assets-as-of"
            type="date"
            name="asOf"
            defaultValue={r.asOf}
            max={r.today}
            className={cn(selectClass, 'w-auto')}
          />
          <Button type="submit" variant="outline">
            Show
          </Button>
        </Form>
        {choices.length > 1 ? (
          <QuerySelect
            key={locationId}
            id="assets-location"
            name="location"
            label="Venue"
            value={locationId}
            options={[
              { value: 'all', label: 'All venues' },
              ...choices.map((l) => ({ value: l.id, label: l.name })),
            ]}
          />
        ) : null}
        <p className="text-body text-muted-foreground">
          What the business owns, and what is left of its value.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Cost" value={money(r.totals.costMinor)} detail={count(r.rows.length)} />
        <StatTile
          label="Lost in value"
          value={money(r.totals.lostMinor)}
          detail="Since they were bought"
        />
        <StatTile label="Left" value={money(r.totals.leftMinor)} detail="Cost less what was lost" />
        <StatTile
          label={`In ${monthLabel(r.month.month)}`}
          value={money(r.month.lossMinor)}
          detail={
            r.month.lossMinor === 0
              ? 'Nothing to post'
              : r.month.posted
                ? 'Posted'
                : `Posts on ${day(monthDays(r.month.month).to)}`
          }
        />
      </div>
      {r.books ? (
        <BooksCheck matches={r.books.matches}>
          {`The ${money(r.totals.leftMinor)}${
            r.books.notInRegisterMinor === 0
              ? ''
              : ` and the ${money(r.books.notInRegisterMinor)} not in it yet`
          } ${r.books.matches ? `equal${r.books.notInRegisterMinor === 0 ? 's' : ''}` : 'should equal'} ${cost.code} ${cost.name} ${money(r.books.costMinor)} less ${lost.code} ${lost.name} ${money(r.books.lostMinor)}.${
            r.books.matches ? '' : ' Nothing has been changed; tell support.'
          }`}
        </BooksCheck>
      ) : (
        <p className="text-body text-muted-foreground">
          One venue only. The whole register is compared with accounts {cost.code} and {lost.code}{' '}
          under all venues.
        </p>
      )}
      {r.waiting.length > 0 ? (
        <Waiting lines={r.waiting} account={cost.code} canManage={canManage} />
      ) : null}
      <Card role="region" aria-label="Assets" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Assets</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Asset</TableHead>
              <TableHead>Venue</TableHead>
              <TableHead>On the books</TableHead>
              <TableHead>Months</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead className="text-right">Lost</TableHead>
              <TableHead className="text-right">Left</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  No assets on this day.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((a) => (
              <TableRow key={a.id}>
                <TableCell>
                  <Link
                    to={`/finance/assets/${a.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {a.name}
                  </Link>
                  <div className="text-body-sm text-muted-foreground">
                    {ASSET_KIND_LABEL[a.kind]}
                    {a.months === 0 ? ' · keeps its value' : ''}
                  </div>
                </TableCell>
                <TableCell>{a.locationName}</TableCell>
                <TableCell className="whitespace-nowrap">{day(a.onBooksFrom)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {a.months === 0 ? '–' : `${a.monthsPosted} of ${a.months}`}
                </TableCell>
                <TableCell className="text-right tabular-nums">{money(a.costMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(a.lostMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(a.leftMinor)}</TableCell>
              </TableRow>
            ))}
            {r.rows.length > 0 ? (
              <TableRow className="font-semibold">
                <TableCell colSpan={4}>{count(r.rows.length)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(r.totals.costMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(r.totals.lostMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(r.totals.leftMinor)}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      {r.closed.length > 0 ? <Closed rows={r.closed} /> : null}
    </div>
  );
}
