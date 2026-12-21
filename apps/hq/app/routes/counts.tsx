import type { StockCountSummary } from '@tably/domain';
import {
  Button,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ClipboardList } from 'lucide-react';
import { Link, redirect, useFetcher } from 'react-router';
import {
  FormError,
  InventoryTabs,
  PageHeader,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/counts';

export const meta: Route.MetaFunction = () => [{ title: 'Stock counts · Tably HQ' }];

export const handle: PageHandle = { section: 'Inventory', title: 'Counts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const { counts } = await apiOrThrow<{ counts: StockCountSummary[] }>(
    context,
    `/locations/${data.locationId}/stock-counts`,
  );
  return { locationId: data.locationId, locationName: data.locationName, counts };
}

export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<ActionResult | Response> {
  const form = await request.formData();
  const locationId = String(form.get('locationId') ?? '');
  const result = await api<{ id: string }>(context, `/locations/${locationId}/stock-counts`, {
    method: 'POST',
    body: { kind: 'first' },
  });
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  return redirect(`/inventory/counts/${result.data.id}`);
}

const KIND = { first: 'Opening stock', regular: 'Count' } as const;

export default function Counts({ loaderData }: Route.ComponentProps) {
  const { locationId, locationName, counts } = loaderData;
  const canCount = usePermissions().includes('inventory:count');
  const fetcher = useFetcher<typeof action>();
  const firstDone = counts.some((c) => c.kind === 'first' && c.status === 'posted');
  const inProgress = counts.find((c) => c.kind === 'first' && c.status !== 'posted');
  return (
    <>
      <PageHeader
        description={`Stock counts at ${locationName}. The first count is the opening stock: what is on the shelves at go-live, and what it cost.`}
        actions={
          canCount && !firstDone && !inProgress ? (
            <fetcher.Form method="post">
              <input type="hidden" name="locationId" value={locationId} />
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                <ClipboardList aria-hidden /> Start opening stock count
              </Button>
            </fetcher.Form>
          ) : inProgress ? (
            <Button asChild>
              <Link to={`/inventory/counts/${inProgress.id}`}>Continue opening stock count</Link>
            </Button>
          ) : undefined
        }
      />
      <InventoryTabs />
      <FormError
        message={
          fetcher.data && 'ok' in fetcher.data && !fetcher.data.ok ? fetcher.data.error : null
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Count</TableHead>
            <TableHead>Started</TableHead>
            <TableHead>By</TableHead>
            <TableHead className="text-right">Items</TableHead>
            <TableHead className="text-right">Value</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {counts.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-muted-foreground">
                No counts yet. Start with the opening stock count.
              </TableCell>
            </TableRow>
          ) : null}
          {counts.map((c) => (
            <TableRow key={c.id}>
              <TableCell className="font-medium">
                <Link to={`/inventory/counts/${c.id}`} className="hover:underline">
                  {KIND[c.kind]}
                </Link>
              </TableCell>
              <TableCell>
                {new Date(c.startedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </TableCell>
              <TableCell>{c.postedByName ?? c.startedByName ?? '—'}</TableCell>
              <TableCell className="text-right tabular-nums">{c.lineCount}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(c.totalValueMinor)}
              </TableCell>
              <TableCell>
                {c.status === 'posted' ? (
                  <StatusPill tone="success">Posted {c.entryDate}</StatusPill>
                ) : (
                  <StatusPill tone="warning">In progress</StatusPill>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
