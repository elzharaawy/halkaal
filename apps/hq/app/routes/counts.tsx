import { STOCK_CATEGORIES, type StockCountSummary } from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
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
import { useState } from 'react';
import {
  Field,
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
import { CATEGORY_LABEL } from '../lib/quantity';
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
  const areas = [
    ...new Set(data.items.filter((i) => i.isActive && i.area).map((i) => i.area!)),
  ].sort((a, b) => a.localeCompare(b));
  return { locationId: data.locationId, locationName: data.locationName, counts, areas };
}

export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<ActionResult | Response> {
  const form = await request.formData();
  const locationId = String(form.get('locationId') ?? '');
  const scope = String(form.get('scope') ?? '');
  const body =
    form.get('kind') === 'regular'
      ? {
          kind: 'regular',
          area: scope.startsWith('area:') ? scope.slice(5) : null,
          category: scope.startsWith('category:') ? scope.slice(9) : null,
        }
      : { kind: 'first' };
  const result = await api<{ id: string }>(context, `/locations/${locationId}/stock-counts`, {
    method: 'POST',
    body,
  });
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  return redirect(`/inventory/counts/${result.data.id}`);
}

const KIND = { first: 'Opening stock', regular: 'Count' } as const;
const countName = (c: StockCountSummary) =>
  c.kind === 'first'
    ? KIND.first
    : `Count${c.scopeArea ? ` · ${c.scopeArea}` : c.scopeCategory ? ` · ${CATEGORY_LABEL[c.scopeCategory]}` : ''}`;

function StartCount({ locationId, areas }: { locationId: string; areas: string[] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useState(false);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <ClipboardList aria-hidden /> Start count
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Start a stock count"
        description="A blind count: what the system expects stays hidden until the count is submitted."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="locationId" value={locationId} />
          <input type="hidden" name="kind" value="regular" />
          <Field label="What to count" htmlFor="count-scope">
            <Select name="scope" defaultValue="all">
              <SelectTrigger id="count-scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Everything</SelectItem>
                {areas.map((a) => (
                  <SelectItem key={a} value={`area:${a}`}>
                    {a}
                  </SelectItem>
                ))}
                {STOCK_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={`category:${c}`}>
                    All {CATEGORY_LABEL[c].toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <FormError
            message={
              fetcher.data && 'ok' in fetcher.data && !fetcher.data.ok ? fetcher.data.error : null
            }
          />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Start counting
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function Counts({ loaderData }: Route.ComponentProps) {
  const { locationId, locationName, counts, areas } = loaderData;
  const canCount = usePermissions().includes('inventory:count');
  const fetcher = useFetcher<typeof action>();
  const firstDone = counts.some((c) => c.kind === 'first' && c.status === 'posted');
  const inProgress = counts.find((c) => c.kind === 'first' && c.status !== 'posted');
  const regularOpen = counts.find((c) => c.kind === 'regular' && c.status !== 'posted');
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
          ) : firstDone && regularOpen ? (
            <Button asChild>
              <Link to={`/inventory/counts/${regularOpen.id}`}>
                {regularOpen.status === 'counted' ? 'Review the count' : 'Continue the count'}
              </Link>
            </Button>
          ) : firstDone && canCount ? (
            <StartCount locationId={locationId} areas={areas} />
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
                  {countName(c)}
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
                {c.kind === 'regular' && c.status !== 'posted'
                  ? '—'
                  : formatMoney(c.totalValueMinor)}
              </TableCell>
              <TableCell>
                {c.status === 'posted' ? (
                  <StatusPill tone="success">Posted {c.entryDate}</StatusPill>
                ) : c.status === 'counted' ? (
                  <StatusPill tone="info">To review</StatusPill>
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
