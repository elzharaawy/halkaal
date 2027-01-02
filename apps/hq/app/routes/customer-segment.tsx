import { CUSTOMERS_SHOWN, segmentText } from '@tably/domain';
import {
  Button,
  Card,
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
import { PageHeader } from '../components/bits';
import { CustomerTabs, FilterChips } from '../components/customers';
import { ExportMenu } from '../components/export-menu';
import { ListSearch } from '../components/list-search';
import { DeleteSegment, SegmentDialog } from '../components/segments';
import { formatMoney } from '../lib/money';
import { day, pct } from '../lib/reports';
import { loadSegment, segmentAction } from '../lib/segments.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/customer-segment';

export const meta: Route.MetaFunction = ({ loaderData }) => [
  { title: `${loaderData?.segment.name ?? 'Segment'} · Tably HQ` },
];
export const handle: PageHandle = {
  section: 'Customers',
  title: 'Segment',
  titleFrom: (d) => (d as { segment: { name: string } } | undefined)?.segment.name ?? null,
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  return loadSegment(request, context, params.segmentId);
}
export async function action({ request, context }: Route.ActionArgs) {
  return segmentAction(request, context);
}

/** When they agreed: the year matters. */
const withYear = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

export default function CustomerSegmentPage({ loaderData }: Route.ComponentProps) {
  const { segment: s, agreed, q } = loaderData;
  const [params] = useSearchParams();
  const period = s.rules.periodDays
    ? `In the last ${s.rules.periodDays} days`
    : 'Since they were added';
  return (
    <div className="grid gap-3">
      <PageHeader
        description={segmentText(s.rules)}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/customers/segments">
                <ArrowLeft aria-hidden /> Segments
              </Link>
            </Button>
            {s.canEdit ? (
              <>
                <DeleteSegment id={s.id} name={s.name} />
                <SegmentDialog id={s.id} segment={s} key={JSON.stringify([s.name, s.rules])}>
                  <Button variant="outline">Edit</Button>
                </SegmentDialog>
              </>
            ) : null}
            <ExportMenu
              path={`/customers/segments/${s.id}/export`}
              query={params.toString()}
              report={null}
            />
          </>
        }
      />
      <CustomerTabs />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Customers"
          value={s.customers.toLocaleString('en-US')}
          detail="Who fit the rules today"
        />
        <StatTile
          label="Agreed to offers by e-mail"
          value={s.offersOk.toLocaleString('en-US')}
          detail={s.customers ? `${pct(s.offersOk, s.customers)} of them` : 'Nobody yet'}
        />
        <StatTile label="Visits" value={s.visits.toLocaleString('en-US')} detail={period} />
        <StatTile label="Spent" value={formatMoney(s.spentMinor)} detail={period} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChips
          label="Show"
          value={agreed ? 'agreed' : 'all'}
          first="all"
          options={[
            { value: 'all', label: 'Everyone' },
            { value: 'agreed', label: 'Agreed to offers' },
          ]}
        />
        <ListSearch
          id="segment-search"
          label="Search this segment"
          placeholder="Name, phone or e-mail"
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Customers in this segment">
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead>Offers by e-mail</TableHead>
              <TableHead className="text-right">Visits</TableHead>
              <TableHead className="text-right">Spent</TableHead>
              <TableHead>Last visit</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {s.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                  {s.customers === 0
                    ? 'Nobody fits these rules today.'
                    : q
                      ? 'Nobody matches this search.'
                      : 'Nobody here agreed to get offers.'}
                </TableCell>
              </TableRow>
            ) : null}
            {s.rows.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <Link to={`/customers/${c.id}`} className="font-medium hover:underline">
                    {c.name}
                  </Link>
                  {c.isCompany ? (
                    <span className="block text-body-sm text-muted-foreground">Company</span>
                  ) : null}
                </TableCell>
                <TableCell>
                  {c.phone ?? <span className="text-muted-foreground">No phone</span>}
                  <span className="block text-body-sm text-muted-foreground">
                    {c.email ?? 'No e-mail'}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {c.offersOkOn ? (
                    <>
                      <StatusPill tone="success">Agreed</StatusPill>
                      <span className="block text-body-sm text-muted-foreground">
                        {withYear(c.offersOkOn)}
                      </span>
                    </>
                  ) : (
                    <StatusPill>Not agreed</StatusPill>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{c.visits}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(c.spentMinor)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {c.lastVisitOn ? (
                    day(c.lastVisitOn)
                  ) : (
                    <span className="text-muted-foreground">Never</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <p className="text-body-sm text-muted-foreground">
        {s.found > CUSTOMERS_SHOWN
          ? `The first ${CUSTOMERS_SHOWN} of ${s.found}: search to find the others; an export has them all. `
          : ''}
        Spent is what they paid for, before tax and after refunds. Do not contact people who did not
        agree: an export says who did.
      </p>
    </div>
  );
}
