import { SEGMENT_IDEAS, segmentText } from '@tably/domain';
import {
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ChevronRight, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader } from '../components/bits';
import { CustomerTabs } from '../components/customers';
import { SegmentDialog } from '../components/segments';
import { loadSegments, segmentAction } from '../lib/segments.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/customer-segments';

export const meta: Route.MetaFunction = () => [{ title: 'Customer segments · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers', title: 'Segments' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSegments(request, context);
}
export async function action({ request, context }: Route.ActionArgs) {
  return segmentAction(request, context);
}

export default function CustomerSegmentsPage({ loaderData }: Route.ComponentProps) {
  const { businessId, segments, canEdit } = loaderData;
  const ideas = canEdit
    ? SEGMENT_IDEAS.filter((i) => !segments.some((s) => s.name === i.name))
    : [];
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Saved groups of customers, to look at and export. Tably sends them nothing."
        actions={
          canEdit ? (
            <SegmentDialog id={businessId}>
              <Button>
                <Plus aria-hidden /> New segment
              </Button>
            </SegmentDialog>
          ) : null
        }
      />
      <CustomerTabs />
      <Card className="overflow-hidden p-0">
        <Table aria-label="Segments">
          <TableHeader>
            <TableRow>
              <TableHead>Segment</TableHead>
              <TableHead>Who is in it</TableHead>
              <TableHead className="text-right">Customers</TableHead>
              <TableHead className="text-right">Agreed to offers</TableHead>
              <TableHead>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {segments.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  No segments yet.
                </TableCell>
              </TableRow>
            ) : null}
            {segments.map((s) => (
              <TableRow key={s.id}>
                <TableCell>
                  <Link to={`/customers/segments/${s.id}`} className="font-medium hover:underline">
                    {s.name}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground">{segmentText(s.rules)}</TableCell>
                <TableCell className="text-right tabular-nums">{s.customers}</TableCell>
                <TableCell className="text-right tabular-nums">{s.offersOk}</TableCell>
                <TableCell className="text-right">
                  <Link to={`/customers/segments/${s.id}`} aria-label={`Open ${s.name}`}>
                    <ChevronRight className="ml-auto size-2" aria-hidden />
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {ideas.length > 0 ? (
        <section aria-label="Ideas" className="grid gap-1">
          <h2 className="text-body font-medium">Start from an idea</h2>
          <div className="grid gap-2 md:grid-cols-3">
            {ideas.map((i) => (
              <Card key={i.name} className="flex items-center justify-between gap-2 p-2">
                <span>
                  <span className="block font-medium">{i.name}</span>
                  <span className="block text-body-sm text-muted-foreground">
                    {segmentText(i.rules)}
                  </span>
                </span>
                <SegmentDialog id={businessId} idea={i}>
                  <Button variant="outline" size="sm" aria-label={`Use ${i.name}`}>
                    Use
                  </Button>
                </SegmentDialog>
              </Card>
            ))}
          </div>
        </section>
      ) : null}
      {canEdit ? null : (
        <p className="text-body-sm text-muted-foreground">
          You see visits and spending at your own locations. Segments are changed by people who
          manage the whole business.
        </p>
      )}
    </div>
  );
}
