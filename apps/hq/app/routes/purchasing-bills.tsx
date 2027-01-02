import type { SupplierBill } from '@tably/domain';
import {
  Button,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '@tably/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useRouteLoaderData, useSearchParams } from 'react-router';
import { CreditDialog, PayDialog } from '../components/bill-dialogs';
import { PageHeader, PurchasingTabs, usePermissions } from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { settleBill } from '../lib/bills.server';
import { loadInventoryContext, loadPlaces } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { BILL_LABEL, BILL_TONE, poNumber, shortDate } from '../lib/purchasing';
import type { loader as appLoader, PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-bills';

export const meta: Route.MetaFunction = () => [{ title: 'Bills · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'Bills' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const { bills } = await apiOrThrow<{ bills: SupplierBill[] }>(
    context,
    `/locations/${data.locationId}/supplier-bills`,
  );
  return {
    locationName: data.locationName,
    bills,
    items: data.items,
    places: (await loadPlaces(context, data))?.places ?? [],
  };
}

export const action = async ({ request, context }: Route.ActionArgs) =>
  settleBill(context, await request.formData());

const FILTERS = [
  { key: 'unpaid', label: 'Unpaid' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'paid', label: 'Paid' },
  { key: 'all', label: 'All' },
] as const;

export default function Bills({ loaderData }: Route.ComponentProps) {
  const { locationName, bills, items, places } = loaderData;
  const canManage = usePermissions().includes('inventory:manage');
  // Outside the plan (a downgrade) what is owed can still be paid; new bills and credit notes are refused.
  const subscription = useRouteLoaderData<typeof appLoader>('routes/app-layout')?.subscription;
  const canAdd = canManage && (subscription?.plan.features.includes('inventory') ?? true);
  const [params, setParams] = useSearchParams();
  const [seen] = useState(() => Date.now());
  const filter = params.get('show') ?? 'unpaid';
  const shown = bills.filter((b) =>
    filter === 'all'
      ? true
      : filter === 'paid'
        ? b.status === 'paid'
        : filter === 'overdue'
          ? b.status === 'overdue'
          : b.status !== 'paid',
  );
  const owed = bills.reduce((s, b) => s + b.balanceMinor, 0);
  const unpaid = bills.filter((b) => b.balanceMinor > 0).length;
  const overdue = bills.filter((b) => b.status === 'overdue');
  const soon = bills.filter(
    (b) =>
      b.status === 'open' &&
      new Date(`${b.dueDate}T00:00:00Z`).getTime() - seen < 7 * 24 * 3600 * 1000,
  );
  const paidTotal = bills.reduce((s, b) => s + b.paidMinor, 0);
  const chip = (active: boolean) =>
    cn(
      'rounded-full border px-1.5 py-0.5 text-body transition-colors',
      active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
    );

  return (
    <>
      <PageHeader
        description={`What ${locationName} owes its suppliers, and what has been paid.`}
        actions={
          canAdd ? (
            <Button asChild>
              <Link to="/purchasing/bills/new">
                <Plus aria-hidden /> New bill
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
        <StatTile
          label="We owe suppliers"
          value={formatMoney(owed)}
          detail={`${unpaid} unpaid bill${unpaid === 1 ? '' : 's'}`}
        />
        <StatTile
          label="Overdue"
          value={formatMoney(overdue.reduce((s, b) => s + b.balanceMinor, 0))}
          detail={`${overdue.length} bill${overdue.length === 1 ? '' : 's'}`}
        />
        <StatTile
          label="Due in 7 days"
          value={formatMoney(soon.reduce((s, b) => s + b.balanceMinor, 0))}
          detail={`${soon.length} bill${soon.length === 1 ? '' : 's'} · ${formatMoney(paidTotal)} paid so far`}
        />
      </div>
      <PurchasingTabs />
      <div className="flex flex-wrap gap-1">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={chip(filter === f.key)}
            onClick={() => setParams({ show: f.key }, { replace: true })}
          >
            {f.label}
          </button>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Supplier</TableHead>
            <TableHead>For</TableHead>
            <TableHead>Invoice</TableHead>
            <TableHead>Due</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead className="text-right">Paid</TableHead>
            <TableHead className="text-right">Owed</TableHead>
            <TableHead>Status</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={9} className="text-center text-muted-foreground">
                No bills here.
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((b) => (
            <TableRow key={b.id}>
              <TableCell className="font-medium">
                <Link to={`/purchasing/bills/${b.id}`} className="hover:underline">
                  {b.supplierName}
                </Link>
              </TableCell>
              <TableCell>
                {b.purchaseOrderId && b.purchaseOrderNumber !== null ? (
                  <Link to={`/purchasing/${b.purchaseOrderId}`} className="hover:underline">
                    {poNumber(b.purchaseOrderNumber)}
                  </Link>
                ) : (
                  (b.description ?? '—')
                )}
              </TableCell>
              <TableCell>{b.invoiceNumber ?? '—'}</TableCell>
              <TableCell>{shortDate(b.dueDate, false)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(b.totalMinor)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(b.paidMinor)}
                {b.creditedMinor > 0 ? (
                  <div className="text-caption text-muted-foreground">
                    + {formatMoney(b.creditedMinor)} credit
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(b.balanceMinor)}
              </TableCell>
              <TableCell>
                <StatusPill tone={BILL_TONE[b.status]}>{BILL_LABEL[b.status]}</StatusPill>
              </TableCell>
              <TableCell className="text-right">
                {canManage && b.balanceMinor > 0 ? (
                  <span className="inline-flex gap-0.5">
                    {canAdd ? <CreditDialog bill={b} items={items} places={places} /> : null}
                    <PayDialog bill={b} />
                  </span>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
