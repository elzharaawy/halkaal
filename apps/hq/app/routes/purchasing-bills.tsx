import type { StockItem, SupplierBill, Suppliers } from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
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
import { FileMinus, HandCoins, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher, useRouteLoaderData, useSearchParams } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  PurchasingTabs,
  TextField,
  fail,
  useDialogState,
  useRecordId,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { selectClass } from '../components/po-form';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { poNumber, shortDate } from '../lib/purchasing';
import { COUNT_UNIT, readQuantity } from '../lib/quantity';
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
  const { suppliers } = await apiOrThrow<Suppliers>(
    context,
    `/businesses/${data.businessId}/suppliers`,
  );
  return {
    locationId: data.locationId,
    locationName: data.locationName,
    bills,
    suppliers,
    items: data.items,
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const kind = text(form, 'kind');
  const amount = parseMajor(text(form, 'amount'));
  if (amount === null || amount <= 0) return fail('Enter an amount like 45.00');
  const done = (r: Awaited<ReturnType<typeof api>>): ActionResult =>
    r.ok ? { ok: true } : fail(r.error?.message ?? 'Something went wrong');
  if (kind === 'pay')
    return done(
      await api(context, `/supplier-bills/${text(form, 'billId')}/payments`, {
        method: 'POST',
        body: {
          id: text(form, 'id'),
          method: text(form, 'method') === 'cash' ? 'cash' : 'bank',
          amountMinor: amount,
          reference: text(form, 'reference') || null,
        },
      }),
    );
  if (kind === 'credit') {
    if (!text(form, 'reason')) return fail('Say what the credit note is for');
    const base = (text(form, 'baseUnit') || 'g') as StockItem['baseUnit'];
    const back = text(form, 'quantity');
    const qty = back ? readQuantity(back, base, COUNT_UNIT[base]) : 0;
    if (qty === null || qty === undefined)
      return fail(`"${back}" is not a quantity, like 5 ${COUNT_UNIT[base]}`);
    return done(
      await api(context, `/supplier-bills/${text(form, 'billId')}/credits`, {
        method: 'POST',
        body: {
          id: text(form, 'id'),
          amountMinor: amount,
          reason: text(form, 'reason'),
          creditNumber: text(form, 'creditNumber') || null,
          stockItemId: text(form, 'stockItemId') || null,
          qtyMilli: qty,
        },
      }),
    );
  }
  if (kind === 'expense') {
    if (!text(form, 'supplierId')) return fail('Choose a supplier');
    if (!text(form, 'description')) return fail('Say what the bill is for');
    return done(
      await api(context, `/locations/${text(form, 'locationId')}/supplier-bills`, {
        method: 'POST',
        body: {
          id: text(form, 'id'),
          supplierId: text(form, 'supplierId'),
          description: text(form, 'description'),
          amountMinor: amount,
          invoiceNumber: text(form, 'invoice') || null,
        },
      }),
    );
  }
  return fail('Unknown action');
}

function PayDialog({ bill }: { bill: SupplierBill }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm" variant="outline">
          <HandCoins aria-hidden /> Pay
        </Button>
      </ModalTrigger>
      <ModalContent title={`Pay ${bill.supplierName}`}>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="pay" />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="billId" value={bill.id} />
          <p className="text-body text-muted-foreground">
            {formatMoney(bill.balanceMinor)} is still owed on this bill.
          </p>
          <TextField
            id={`pay-amount-${bill.id}`}
            name="amount"
            label="Amount"
            inputMode="decimal"
            defaultValue={toMajor(bill.balanceMinor)}
            required
          />
          <Field label="Paid from" htmlFor={`pay-method-${bill.id}`}>
            <select id={`pay-method-${bill.id}`} name="method" className={selectClass}>
              <option value="bank">Bank</option>
              <option value="cash">Cash drawer (a paid-out in the open shift)</option>
            </select>
          </Field>
          <TextField id={`pay-ref-${bill.id}`} name="reference" label="Reference (optional)" />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Paying…' : 'Record payment'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function CreditDialog({ bill, items }: { bill: SupplierBill; items: StockItem[] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  const onBill = items.filter((i) => bill.stockItemIds.includes(i.id));
  const [itemId, setItemId] = useState(onBill[0]?.id ?? '');
  const item = onBill.find((i) => i.id === itemId);
  const unit = item ? (COUNT_UNIT[item.baseUnit] === 'l' ? 'L' : COUNT_UNIT[item.baseUnit]) : '';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm" variant="ghost">
          <FileMinus aria-hidden /> Credit note
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Credit note from ${bill.supplierName}`}
        description={
          bill.kind === 'goods'
            ? 'It lowers what this bill owes. Goods sent back leave stock at their cost; a price allowance lowers the value of what is still on hand (on stock already used it lowers cost of sales).'
            : 'It lowers what this bill owes and the expense it was entered against.'
        }
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="credit" />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="billId" value={bill.id} />
          <input type="hidden" name="baseUnit" value={item?.baseUnit ?? ''} />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id={`credit-amount-${bill.id}`}
              name="amount"
              label="Amount"
              inputMode="decimal"
              hint={`Up to ${formatMoney(bill.balanceMinor)}`}
              required
            />
            <TextField
              id={`credit-number-${bill.id}`}
              name="creditNumber"
              label="Credit note no. (optional)"
            />
          </div>
          <TextField
            id={`credit-reason-${bill.id}`}
            name="reason"
            label="Reason"
            required
            maxLength={200}
          />
          {bill.kind === 'goods' ? (
            <div className="grid grid-cols-2 gap-2">
              <Field label="Stock item" htmlFor={`credit-item-${bill.id}`}>
                <select
                  id={`credit-item-${bill.id}`}
                  name="stockItemId"
                  className={selectClass}
                  value={itemId}
                  onChange={(e) => setItemId(e.target.value)}
                >
                  {onBill.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </Field>
              <TextField
                id={`credit-qty-${bill.id}`}
                name="quantity"
                label="Sent back (optional)"
                hint={`Blank for a price allowance; a bare number is ${unit}`}
                inputMode="decimal"
              />
            </div>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Record credit note
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function ExpenseDialog({
  locationId,
  suppliers,
}: {
  locationId: string;
  suppliers: Suppliers['suppliers'];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  const usable = suppliers.filter((s) => s.isActive);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <Plus aria-hidden /> Bill for supplies
        </Button>
      </ModalTrigger>
      <ModalContent title="Bill for something that is not stock">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="expense" />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="locationId" value={locationId} />
          <p className="text-body text-muted-foreground">
            Cleaning supplies, repairs and the like go straight to an expense (6300 Cleaning and
            supplies). They are never counted or put in recipes.
          </p>
          <Field label="Supplier" htmlFor="exp-supplier">
            <select id="exp-supplier" name="supplierId" className={selectClass} defaultValue="">
              <option value="" disabled>
                Choose a supplier
              </option>
              {usable.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <TextField id="exp-desc" name="description" label="What is it for" required />
          <div className="grid grid-cols-2 gap-2">
            <TextField id="exp-amount" name="amount" label="Amount" inputMode="decimal" required />
            <TextField id="exp-invoice" name="invoice" label="Invoice number" />
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Saving…' : 'Save bill'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const FILTERS = [
  { key: 'unpaid', label: 'Unpaid' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'paid', label: 'Paid' },
  { key: 'all', label: 'All' },
] as const;

export default function Bills({ loaderData }: Route.ComponentProps) {
  const { locationId, locationName, bills, suppliers, items } = loaderData;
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
          canAdd ? <ExpenseDialog locationId={locationId} suppliers={suppliers} /> : undefined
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
              <TableCell className="font-medium">{b.supplierName}</TableCell>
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
                <StatusPill
                  tone={
                    b.status === 'paid' ? 'success' : b.status === 'overdue' ? 'danger' : 'info'
                  }
                >
                  {b.status === 'paid' ? 'Paid' : b.status === 'overdue' ? 'Overdue' : 'Open'}
                </StatusPill>
              </TableCell>
              <TableCell className="text-right">
                {canManage && b.balanceMinor > 0 ? (
                  <span className="inline-flex gap-0.5">
                    {canAdd ? <CreditDialog bill={b} items={items} /> : null}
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
