import type { StoragePlaces, SupplierBillDetail } from '@tably/domain';
import {
  Card,
  CardContent,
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
import { Link, useRouteLoaderData } from 'react-router';
import { CreditDialog, PayDialog } from '../components/bill-dialogs';
import { PageHeader, PurchasingTabs, usePermissions } from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import { billEquipment } from '../lib/assets.server';
import { settleBill } from '../lib/bills.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney, toMajor } from '../lib/money';
import { BILL_LABEL, BILL_TONE, poNumber, rateText, shortDate, unitsText } from '../lib/purchasing';
import type { loader as appLoader, PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-bill';

const titleOf = (b: SupplierBillDetail['bill']) =>
  b.invoiceNumber ? `${b.supplierName} · ${b.invoiceNumber}` : b.supplierName;

export const meta: Route.MetaFunction = ({ loaderData }) => [
  { title: `${loaderData ? titleOf(loaderData.detail.bill) : 'Bill'} · Tably HQ` },
];

export const handle: PageHandle = {
  section: 'Purchasing · Bills',
  title: 'Bill',
  titleFrom: (d) => {
    const bill = (d as { detail?: SupplierBillDetail } | undefined)?.detail?.bill;
    return bill ? titleOf(bill) : null;
  },
};

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const detail = await apiOrThrow<SupplierBillDetail>(context, `/supplier-bills/${params.id}`);
  const { items, businessId } = await loadInventoryContext(request, context);
  // Goods are sent back from a storage place of the bill's own location.
  const { places } =
    detail.bill.kind === 'goods'
      ? await apiOrThrow<StoragePlaces>(
          context,
          `/locations/${detail.bill.locationId}/storage-places`,
        )
      : { places: [] };
  const equipment =
    detail.bill.kind === 'goods' ? null : await billEquipment(context, businessId, params.id);
  return { detail, items, places, equipment };
}

export async function action({ request, context, params }: Route.ActionArgs) {
  const form = await request.formData();
  form.set('billId', params.id);
  return settleBill(context, form);
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

export default function BillPage({ loaderData }: Route.ComponentProps) {
  const {
    detail: { bill: b, books },
    items,
    places,
    equipment,
  } = loaderData;
  const clock = useClockOf()(b.locationId);
  const canManage = usePermissions().includes('inventory:manage');
  // Outside the plan (a downgrade) what is owed can still be paid; credit notes are refused.
  const subscription = useRouteLoaderData<typeof appLoader>('routes/app-layout')?.subscription;
  const canCredit = canManage && (subscription?.plan.features.includes('inventory') ?? true);
  const ledger = (accountId: string | null, label: string) =>
    books && accountId ? (
      <Link to={`/finance/ledger?account=${accountId}`} className="text-primary hover:underline">
        {label}
      </Link>
    ) : (
      label
    );
  const entry = (e: { id: string; ref: string } | null | undefined) =>
    e ? (
      <Link to={`/finance/journal/${e.id}`} className="text-primary hover:underline">
        {e.ref}
      </Link>
    ) : (
      '—'
    );
  const lineNo = new Map(b.lines.map((l) => [l.id, l.lineNo]));
  const itemName = new Map(b.lines.map((l) => [l.stockItemId, l.description]));
  const settled = [
    ...b.payments.map((p) => ({
      id: p.id,
      at: p.paidAt,
      what: p.method === 'cash' ? 'Paid from the cash drawer' : 'Paid from the bank',
      detail: p.reference,
      by: p.byName,
      amountMinor: p.amountMinor,
    })),
    ...b.credits.map((c) => ({
      id: c.id,
      at: c.createdAt,
      what: c.creditNumber ? `Credit note ${c.creditNumber}` : 'Credit note',
      detail: [
        c.billLineId ? `Line ${lineNo.get(c.billLineId)}` : null,
        c.stockItemId ? itemName.get(c.stockItemId) : null,
        c.reason,
      ]
        .filter(Boolean)
        .join(' · '),
      by: c.createdByName,
      amountMinor: c.amountMinor,
    })),
  ].sort((x, y) => y.at.localeCompare(x.at));

  return (
    <>
      <PageHeader
        description={
          b.kind === 'goods'
            ? 'Made by the delivery, with its lines.'
            : (b.description ?? 'A bill for things that are not stock.')
        }
        actions={
          canManage && b.balanceMinor > 0 ? (
            <>
              {canCredit ? <CreditDialog bill={b} items={items} places={places} size="md" /> : null}
              <PayDialog bill={b} size="md" />
            </>
          ) : undefined
        }
      />
      <PurchasingTabs />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Total"
          value={formatMoney(b.totalMinor)}
          detail={`Bill of ${shortDate(b.billDate, false)}, ${b.billDate.slice(0, 4)}`}
        />
        <StatTile
          label="Paid"
          value={formatMoney(b.paidMinor)}
          detail={count(b.payments.length, 'payment')}
        />
        <StatTile
          label="Credited"
          value={formatMoney(b.creditedMinor)}
          detail={count(b.credits.length, 'credit note')}
        />
        <StatTile label="Still owed" value={formatMoney(b.balanceMinor)}>
          <div className="flex items-center gap-1 text-body-sm text-muted-foreground">
            Due {shortDate(b.dueDate, false)}
            <StatusPill tone={BILL_TONE[b.status]}>{BILL_LABEL[b.status]}</StatusPill>
          </div>
        </StatTile>
      </div>
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>What was bought</CardTitle>
          {b.purchaseOrderId && b.purchaseOrderNumber !== null ? (
            <Link to={`/purchasing/${b.purchaseOrderId}`} className="text-primary hover:underline">
              {poNumber(b.purchaseOrderNumber)}
            </Link>
          ) : null}
        </CardHeader>
        <Table className="rounded-none border-0 border-t">
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Account</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Unit price</TableHead>
              <TableHead className="text-right">Discount</TableHead>
              <TableHead className="text-right">
                {b.kind === 'goods' ? 'Tax and delivery' : 'Tax'}
              </TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="text-right">Credited</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="tabular-nums">
            {b.lines.map((l) => (
              <TableRow key={l.lineNo}>
                <TableCell>{l.lineNo}</TableCell>
                <TableCell>
                  {l.description}
                  {equipment && l.accountId === equipment.account.id ? (
                    <div className="text-body-sm text-muted-foreground">
                      Equipment ·{' '}
                      <Link
                        to={`/finance/assets/new?${new URLSearchParams({
                          line: equipment.lineId,
                          name: l.description,
                          cost: toMajor(
                            Math.min(l.totalMinor - l.creditedMinor, equipment.leftMinor),
                          ),
                        }).toString()}`}
                        className="text-primary hover:underline"
                      >
                        Add it to the fixed assets
                      </Link>
                    </div>
                  ) : null}
                </TableCell>
                <TableCell>{ledger(l.accountId, `${l.accountCode} ${l.accountName}`)}</TableCell>
                <TableCell className="text-right">
                  {unitsText(l.qtyMilli)}
                  {l.unitName ? <span className="text-muted-foreground"> {l.unitName}</span> : null}
                </TableCell>
                <TableCell className="text-right">{formatMoney(l.unitPriceMinor)}</TableCell>
                <TableCell className="text-right">
                  {l.discountMinor > 0 ? formatMoney(-l.discountMinor) : '—'}
                  {l.discountMinor > 0 && l.discountPpm !== null ? (
                    <span className="text-muted-foreground"> {rateText(l.discountPpm)}%</span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right">
                  {l.taxMinor > 0 ? formatMoney(l.taxMinor) : '—'}
                  {l.taxMinor > 0 && l.taxRatePpm !== null ? (
                    <span className="text-muted-foreground"> {rateText(l.taxRatePpm)}%</span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right font-semibold">
                  {formatMoney(l.totalMinor)}
                </TableCell>
                <TableCell className="text-right">
                  {l.creditedMinor > 0 ? formatMoney(-l.creditedMinor) : '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {equipment ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body text-info">
          The bill posted the equipment to {equipment.account.code}. Adding it to the fixed assets
          posts nothing more: only its months.
        </p>
      ) : null}
      <div className="grid items-start gap-2 xl:grid-cols-[1fr_26rem]">
        <Card>
          <CardHeader>
            <CardTitle>Payments and credit notes</CardTitle>
          </CardHeader>
          <Table className="rounded-none border-0 border-t">
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>What</TableHead>
                <TableHead>By</TableHead>
                {books ? <TableHead>Entry</TableHead> : null}
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {settled.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    Nothing paid or credited yet.
                  </TableCell>
                </TableRow>
              ) : null}
              {settled.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>{clock.dayTime(s.at)}</TableCell>
                  <TableCell>
                    <span className="font-medium">{s.what}</span>
                    {s.detail ? (
                      <div className="text-body-sm text-muted-foreground">{s.detail}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>{s.by ?? '—'}</TableCell>
                  {books ? <TableCell>{entry(books.settled[s.id])}</TableCell> : null}
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(-s.amountMinor)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{books ? 'In the books' : 'Entered'}</CardTitle>
            {books?.entry ? entry(books.entry) : null}
          </CardHeader>
          <CardContent className="grid gap-1.5">
            {books?.entry ? (
              <ul className="divide-y text-body tabular-nums">
                {books.entry.lines.map((l, i) => (
                  <li key={i} className="grid grid-cols-[1fr_7rem_7rem] py-1">
                    <span>
                      {l.code} {l.name}
                    </span>
                    <span className="text-right">
                      {l.debitMinor > 0 ? formatMoney(l.debitMinor) : ''}
                    </span>
                    <span className="text-right">
                      {l.creditMinor > 0 ? formatMoney(l.creditMinor) : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-body-sm text-muted-foreground">
              Entered by {b.createdByName ?? 'staff'}, {clock.dayTime(b.createdAt)}
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
