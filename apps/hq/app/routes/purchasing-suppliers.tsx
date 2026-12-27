import type { NamedAccount, StockItem, Supplier, SupplierBalances } from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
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
  cn,
} from '@tably/ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { AccountName } from '../components/account-name';
import {
  Field,
  FormError,
  PageHeader,
  PurchasingTabs,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-suppliers';

export const meta: Route.MetaFunction = () => [{ title: 'Suppliers · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'Suppliers' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const wanted = new URL(request.url).searchParams.get('supplier');
  const selectedId =
    data.suppliers.find((s) => s.id === wanted)?.id ?? data.suppliers[0]?.id ?? null;
  const owed = await apiOrThrow<SupplierBalances>(
    context,
    `/businesses/${data.businessId}/supplier-balances`,
  );
  return { ...data, selectedId, owed };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const kind = text(form, 'kind');
  const done = (r: Awaited<ReturnType<typeof api>>): ActionResult =>
    r.ok ? { ok: true } : fail(r.error?.message ?? 'Something went wrong');
  if (kind === 'supplier') {
    const id = text(form, 'id');
    const terms = Number(text(form, 'terms') || '14');
    if (!Number.isInteger(terms) || terms < 0 || terms > 365)
      return fail('Payment terms are a number of days, 0 to 365');
    const body = {
      name: text(form, 'name'),
      contactName: text(form, 'contactName') || null,
      email: text(form, 'email') || null,
      phone: text(form, 'phone') || null,
      notes: text(form, 'notes') || null,
      paymentTermsDays: terms,
      expenseOnly: form.get('expenseOnly') === 'on',
      ...(id ? { isActive: form.get('isActive') === 'on' } : {}),
    };
    return done(
      id
        ? await api(context, `/suppliers/${id}`, { method: 'PATCH', body })
        : await api(context, `/businesses/${text(form, 'businessId')}/suppliers`, {
            method: 'POST',
            body,
          }),
    );
  }
  if (kind === 'addItem') {
    const raw = text(form, 'price');
    const price = raw === '' ? null : parseMajor(raw);
    if (price === null && raw !== '') return fail('Enter a price like 9.80');
    if (!text(form, 'stockItemId') || !text(form, 'unitId'))
      return fail('Choose an item and a unit');
    return done(
      await api(context, `/suppliers/${text(form, 'supplierId')}/items`, {
        method: 'POST',
        body: {
          stockItemId: text(form, 'stockItemId'),
          unitId: text(form, 'unitId'),
          supplierSku: text(form, 'sku') || null,
          priceMinor: price,
        },
      }),
    );
  }
  if (kind === 'price') {
    const price = parseMajor(text(form, 'price'));
    if (price === null) return fail('Enter a price like 9.80');
    return done(
      await api(context, `/supplier-items/${text(form, 'lineId')}`, {
        method: 'PATCH',
        body: { priceMinor: price },
      }),
    );
  }
  if (kind === 'removeItem')
    return done(
      await api(context, `/supplier-items/${text(form, 'lineId')}`, { method: 'DELETE' }),
    );
  return fail('Unknown action');
}

function SupplierDialog({ businessId, supplier }: { businessId: string; supplier?: Supplier }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const key = supplier?.id ?? 'new';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {supplier ? (
          <Button variant="outline" size="sm">
            <Pencil aria-hidden /> Edit
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden /> New supplier
          </Button>
        )}
      </ModalTrigger>
      <ModalContent title={supplier ? `Edit ${supplier.name}` : 'New supplier'}>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="supplier" />
          <input type="hidden" name="id" value={supplier?.id ?? ''} />
          <input type="hidden" name="businessId" value={businessId} />
          <TextField
            id={`s-name-${key}`}
            name="name"
            label="Name"
            defaultValue={supplier?.name}
            required
          />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id={`s-contact-${key}`}
              name="contactName"
              label="Contact"
              defaultValue={supplier?.contactName ?? ''}
            />
            <TextField
              id={`s-phone-${key}`}
              name="phone"
              label="Phone"
              defaultValue={supplier?.phone ?? ''}
            />
            <TextField
              id={`s-email-${key}`}
              name="email"
              label="Email"
              type="email"
              defaultValue={supplier?.email ?? ''}
            />
            <TextField
              id={`s-terms-${key}`}
              name="terms"
              label="Pay within (days)"
              inputMode="numeric"
              defaultValue={supplier?.paymentTermsDays ?? 14}
            />
          </div>
          <TextField
            id={`s-notes-${key}`}
            name="notes"
            label="Notes"
            defaultValue={supplier?.notes ?? ''}
          />
          <label className="flex items-center gap-1 text-sm">
            <input
              type="checkbox"
              name="expenseOnly"
              defaultChecked={supplier?.expenseOnly}
              className="size-2 accent-primary"
            />
            Sells things that are not stock (cleaning supplies): bills only
          </label>
          {supplier ? (
            <label className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                name="isActive"
                defaultChecked={supplier.isActive}
                className="size-2 accent-primary"
              />
              In use (untick to archive)
            </label>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Saving…' : 'Save'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function PriceCell({
  lineId,
  priceMinor,
  canManage,
}: {
  lineId: string;
  priceMinor: number | null;
  canManage: boolean;
}) {
  const fetcher = useFetcher<typeof action>();
  if (!canManage)
    return (
      <span className="tabular-nums">{priceMinor === null ? '—' : formatMoney(priceMinor)}</span>
    );
  return (
    <fetcher.Form method="post" className="inline-flex items-center gap-0.5">
      <input type="hidden" name="kind" value="price" />
      <input type="hidden" name="lineId" value={lineId} />
      <span className="text-muted-foreground">$</span>
      <input
        name="price"
        aria-label="Price"
        defaultValue={priceMinor === null ? '' : toMajor(priceMinor)}
        inputMode="decimal"
        className="h-4 w-10 rounded-md border bg-surface px-1 text-right text-sm tabular-nums"
        onBlur={(e) => {
          if (e.currentTarget.value !== (priceMinor === null ? '' : toMajor(priceMinor)))
            fetcher.submit(e.currentTarget.form);
        }}
      />
      {fetcher.data && !fetcher.data.ok ? (
        <span role="alert" className="text-xs text-danger">
          {fetcher.data.error}
        </span>
      ) : null}
    </fetcher.Form>
  );
}

function ItemLine({
  line,
  item,
  canManage,
}: {
  line: Supplier['items'][number];
  item: StockItem | undefined;
  canManage: boolean;
}) {
  const fetcher = useFetcher<typeof action>();
  const unit = item?.units.find((u) => u.id === line.unitId);
  return (
    <TableRow>
      <TableCell className="font-medium">{item?.name ?? 'Unknown item'}</TableCell>
      <TableCell>{unit?.name ?? '—'}</TableCell>
      <TableCell className="text-right">
        <PriceCell lineId={line.id} priceMinor={line.priceMinor} canManage={canManage} />
      </TableCell>
      <TableCell className="text-right">
        {canManage ? (
          <fetcher.Form method="post">
            <input type="hidden" name="kind" value="removeItem" />
            <input type="hidden" name="lineId" value={line.id} />
            <Button
              type="submit"
              variant="ghost"
              size="icon"
              aria-label={`Stop listing ${item?.name ?? 'item'}`}
              disabled={fetcher.state !== 'idle'}
            >
              <Trash2 aria-hidden />
            </Button>
          </fetcher.Form>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

function AddItemForm({ supplier, items }: { supplier: Supplier; items: StockItem[] }) {
  const fetcher = useFetcher<typeof action>();
  const [itemId, setItemId] = useState('');
  const item = items.find((i) => i.id === itemId);
  const candidates = items.filter((i) => i.isActive && !i.isPrepared && i.units.length > 0);
  return (
    <fetcher.Form
      key={fetcher.data?.ok ? `reset-${supplier.items.length}` : 'form'}
      method="post"
      className="grid gap-1 border-t pt-2"
    >
      <input type="hidden" name="kind" value="addItem" />
      <input type="hidden" name="supplierId" value={supplier.id} />
      <input type="hidden" name="stockItemId" value={itemId} />
      <div className="grid grid-cols-2 gap-1">
        <Field label="Sells" htmlFor="add-item">
          <Select value={itemId} onValueChange={setItemId}>
            <SelectTrigger id="add-item">
              <SelectValue placeholder="Choose a stock item" />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((i) => (
                <SelectItem key={i.id} value={i.id}>
                  {i.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="In" htmlFor="add-unit">
          <Select
            key={itemId}
            name="unitId"
            defaultValue={item?.units.find((u) => u.isDefault)?.id ?? item?.units[0]?.id}
            disabled={!item}
          >
            <SelectTrigger id="add-unit">
              <SelectValue placeholder="Unit" />
            </SelectTrigger>
            <SelectContent>
              {(item?.units ?? []).map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <TextField id="add-price" name="price" label="Price ($ per unit)" inputMode="decimal" />
        <TextField id="add-sku" name="sku" label="Their code" />
      </div>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <div>
        <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle' || !itemId}>
          <Plus aria-hidden /> Add to {supplier.name}
        </Button>
      </div>
    </fetcher.Form>
  );
}

/** Bills + typed by hand = the account; shown to people who may see the books of all locations. */
function OwedAgainstBooks({
  books,
  account,
}: {
  books: NonNullable<SupplierBalances['books']>;
  account: NamedAccount;
}) {
  const figures = [
    ['Owed on bills', books.billsMinor],
    ['Typed by hand in the journal', books.typedMinor],
    [`Balance of ${account.code}`, books.balanceMinor],
  ] as const;
  return (
    <section
      aria-label="Owed to suppliers, against the books"
      className="grid gap-1.5 rounded-lg border bg-surface p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h2 className="text-body-lg font-semibold">
          Owed to suppliers, against <AccountName account={account} />
        </h2>
        <StatusPill tone={books.matches ? 'success' : 'danger'}>
          {books.matches ? 'Adds up' : 'Does not add up'}
        </StatusPill>
      </div>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        {figures.map(([label, minor], i) => (
          <Fragment key={label}>
            {i > 0 ? (
              <span aria-hidden className="text-title text-muted-foreground">
                {i === 1 ? '+' : books.matches ? '=' : '≠'}
              </span>
            ) : null}
            <div>
              <p className="text-body text-muted-foreground">{label}</p>
              <p className="text-title font-semibold tabular-nums">{formatMoney(minor)}</p>
            </div>
          </Fragment>
        ))}
      </div>
      {books.matches ? null : (
        <p role="alert" className="text-body-sm text-danger">
          The bills and the account are{' '}
          {formatMoney(Math.abs(books.balanceMinor - books.billsMinor - books.typedMinor))} apart.
          Nothing has been changed; tell support.
        </p>
      )}
    </section>
  );
}

export default function Suppliers({ loaderData }: Route.ComponentProps) {
  const { businessId, suppliers, items, selectedId, owed } = loaderData;
  const canManage = usePermissions().includes('inventory:manage');
  const selected = suppliers.find((s) => s.id === selectedId);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const debts = new Map(owed.balances.map((b) => [b.supplierId, b]));
  const debt = selected && debts.get(selected.id);
  return (
    <>
      <PageHeader
        description="Who you buy from, on what terms, and what each one sells."
        actions={canManage ? <SupplierDialog businessId={businessId} /> : undefined}
      />
      <PurchasingTabs />
      {owed.books && owed.account ? (
        <OwedAgainstBooks books={owed.books} account={owed.account} />
      ) : null}
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Supplier</TableHead>
              <TableHead>Terms</TableHead>
              <TableHead className="text-right">We owe</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {suppliers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="text-center text-muted-foreground">
                  No suppliers yet.
                </TableCell>
              </TableRow>
            ) : null}
            {suppliers.map((s) => (
              <TableRow key={s.id} className={cn(s.id === selectedId && 'bg-primary-soft')}>
                <TableCell className="font-medium">
                  <Link to={`?supplier=${s.id}`} className="hover:underline">
                    {s.name}
                  </Link>
                  <div className="text-xs font-normal text-muted-foreground">
                    {s.expenseOnly ? 'Expense only · not stock' : (s.contactName ?? s.email ?? '')}
                  </div>
                </TableCell>
                <TableCell>
                  Net {s.paymentTermsDays}
                  {s.isActive ? null : <StatusPill className="ml-1">Archived</StatusPill>}
                </TableCell>
                <TableCell
                  className={cn(
                    'text-right tabular-nums',
                    !debts.get(s.id)?.owedMinor && 'text-muted-foreground',
                  )}
                >
                  {formatMoney(debts.get(s.id)?.owedMinor ?? 0)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {selected ? (
          <Card>
            <CardHeader className="flex-row items-start justify-between gap-2">
              <div>
                <CardTitle>{selected.name}</CardTitle>
                <p className="text-body text-muted-foreground">
                  Net {selected.paymentTermsDays} days
                  {selected.expenseOnly ? ' · expense only' : ` · ${selected.items.length} items`}
                  {selected.phone ? ` · ${selected.phone}` : ''}
                  {selected.email ? ` · ${selected.email}` : ''}
                </p>
              </div>
              {canManage ? (
                <SupplierDialog key={selected.id} businessId={businessId} supplier={selected} />
              ) : null}
            </CardHeader>
            <CardContent className="grid gap-2">
              <div className="grid gap-0.5 rounded-lg border p-2">
                <p className="text-body text-muted-foreground">
                  Owed on{' '}
                  {owed.account ? <AccountName account={owed.account} /> : 'Accounts payable'}
                </p>
                <p className="text-title font-semibold tabular-nums">
                  {formatMoney(debt?.owedMinor ?? 0)}
                </p>
                <p className="text-body-sm text-muted-foreground">
                  {debt?.openBills ?? 0} open bill{debt?.openBills === 1 ? '' : 's'}
                  {debt?.overdueBills ? `, ${debt.overdueBills} overdue` : ''}
                </p>
              </div>
              <p className="text-body-sm text-muted-foreground">
                Every bill of this supplier raises what is owed on this account; a payment or credit
                note lowers it.
              </p>
              {selected.notes ? <p className="text-body">{selected.notes}</p> : null}
              {selected.expenseOnly ? (
                <p className="text-muted-foreground">
                  Cleaning supplies and other non-stock buys are entered as expenses on a bill.
                  Nothing here is counted or used in recipes.
                </p>
              ) : (
                <>
                  <h3 className="text-body-lg font-semibold">Items they sell</h3>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Unit</TableHead>
                        <TableHead className="text-right">Price</TableHead>
                        <TableHead>
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {selected.items.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-muted-foreground">
                            Nothing listed yet.
                          </TableCell>
                        </TableRow>
                      ) : null}
                      {selected.items.map((l) => (
                        <ItemLine
                          key={l.id}
                          line={l}
                          item={itemById.get(l.stockItemId)}
                          canManage={canManage}
                        />
                      ))}
                    </TableBody>
                  </Table>
                  {canManage ? (
                    <AddItemForm key={selected.id} supplier={selected} items={items} />
                  ) : null}
                </>
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </>
  );
}
