import type { MenuItem } from '@tably/domain';
import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  MenuTabs,
  PageHeader,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { api } from '../lib/api.server';
import { loadMenuContext } from '../lib/menu.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import type { Route } from './+types/menu';

export const meta: Route.MetaFunction = () => [{ title: 'Menu · Tably HQ' }];

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadMenuContext(request, context);
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const id = text(form, 'id');
  const price = parseMajor(text(form, 'price'));
  if (price === null) return fail('Enter a price like 12.50');
  const body = {
    name: text(form, 'name'),
    description: text(form, 'description') || null,
    categoryId: text(form, 'categoryId'),
    taxCategoryId: text(form, 'taxCategoryId'),
    stationId: text(form, 'stationId').startsWith('__') ? null : text(form, 'stationId') || null,
    basePriceMinor: price,
    isActive: form.get('isActive') === 'on',
    modifierGroupIds: form.getAll('modifierGroupIds').map(String),
  };
  if (!body.categoryId || !body.taxCategoryId) return fail('Choose a category and a tax rate');
  const result = id
    ? await api(context, `/menu-items/${id}`, { method: 'PATCH', body })
    : await api(context, `/businesses/${text(form, 'businessId')}/menu-items`, {
        method: 'POST',
        body,
      });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

type Menu = Route.ComponentProps['loaderData']['menu'];
const NONE = '__none';

function ItemForm({
  menu,
  businessId,
  item,
  onSaved,
}: {
  menu: Menu;
  businessId: string;
  item?: MenuItem;
  onSaved: () => void;
}) {
  const fetcher = useFetcher<typeof action>();
  const [seen, setSeen] = useState(fetcher.data);
  if (fetcher.data !== seen) {
    setSeen(fetcher.data);
    if (fetcher.data?.ok) onSaved();
  }
  const key = item?.id ?? 'new';
  const activeGroups = menu.modifierGroups.filter((g) => g.isActive);
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="id" value={item?.id ?? ''} />
      <input type="hidden" name="businessId" value={businessId} />
      <TextField id={`name-${key}`} name="name" label="Name" defaultValue={item?.name} required />
      <TextField
        id={`desc-${key}`}
        name="description"
        label="Description"
        defaultValue={item?.description ?? ''}
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id={`price-${key}`}
          name="price"
          label="Price ($, before tax)"
          inputMode="decimal"
          defaultValue={item ? toMajor(item.basePriceMinor) : ''}
          required
        />
        <Field label="Category" htmlFor={`cat-${key}`}>
          <Select name="categoryId" defaultValue={item?.categoryId ?? menu.categories[0]?.id}>
            <SelectTrigger id={`cat-${key}`}>
              <SelectValue placeholder="Choose" />
            </SelectTrigger>
            <SelectContent>
              {menu.categories
                .filter((c) => c.isActive || c.id === item?.categoryId)
                .map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Tax rate" htmlFor={`tax-${key}`}>
          <Select
            name="taxCategoryId"
            defaultValue={item?.taxCategoryId ?? menu.taxCategories[0]?.id}
          >
            <SelectTrigger id={`tax-${key}`}>
              <SelectValue placeholder="Choose" />
            </SelectTrigger>
            <SelectContent>
              {menu.taxCategories
                .filter((t) => t.isActive || t.id === item?.taxCategoryId)
                .map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Kitchen station" htmlFor={`st-${key}`}>
          <Select name="stationId" defaultValue={item?.stationId ?? NONE}>
            <SelectTrigger id={`st-${key}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>No station</SelectItem>
              {menu.stations.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      {activeGroups.length > 0 ? (
        <fieldset className="grid gap-0.5">
          <legend className="text-sm font-medium">Modifier groups</legend>
          {activeGroups.map((g) => (
            <label key={g.id} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                name="modifierGroupIds"
                value={g.id}
                defaultChecked={item?.modifierGroupIds.includes(g.id)}
                className="size-2 accent-[var(--primary)]"
              />
              {g.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className="flex items-center gap-1 text-sm">
        <input
          type="checkbox"
          name="isActive"
          defaultChecked={item?.isActive ?? true}
          className="size-2 accent-[var(--primary)]"
        />
        On the menu (untick to archive)
      </label>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <Button type="submit" disabled={fetcher.state !== 'idle'}>
        {fetcher.state !== 'idle' ? 'Saving…' : item ? 'Save item' : 'Add item'}
      </Button>
    </fetcher.Form>
  );
}

function ItemSheet({
  menu,
  businessId,
  item,
}: {
  menu: Menu;
  businessId: string;
  item?: MenuItem;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {item ? (
          <Button variant="ghost" size="sm" aria-label={`Edit ${item.name}`}>
            <Pencil aria-hidden /> Edit
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden /> Add item
          </Button>
        )}
      </SheetTrigger>
      <SheetContent
        title={item ? item.name : 'New menu item'}
        description="Prices are before tax; sales tax is added at the till. Overrides per location are set separately."
      >
        <ItemForm menu={menu} businessId={businessId} item={item} onSaved={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}

export default function MenuItems({ loaderData }: Route.ComponentProps) {
  const { menu, businessId, businessName } = loaderData;
  const taxName = new Map(menu.taxCategories.map((t) => [t.id, t.name]));
  const stationName = new Map(menu.stations.map((s) => [s.id, s.name]));
  const canAdd = menu.categories.length > 0 && menu.taxCategories.length > 0;
  return (
    <>
      <PageHeader
        title="Menu"
        description={`Items sold by ${businessName}.`}
        actions={canAdd ? <ItemSheet menu={menu} businessId={businessId} /> : null}
      />
      <MenuTabs />
      {!canAdd ? (
        <p className="text-sm text-muted-foreground">
          Create at least one category and one tax rate under “Categories & tax” first.
        </p>
      ) : null}
      {menu.categories.map((category) => {
        const items = menu.items.filter((i) => i.categoryId === category.id);
        return (
          <section key={category.id} className="grid gap-1" aria-label={category.name}>
            <h2 className="text-lg font-semibold">
              {category.name}
              {!category.isActive ? <Badge className="ml-1">Archived</Badge> : null}
            </h2>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Tax</TableHead>
                  <TableHead>Station</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground">
                      No items in this category.
                    </TableCell>
                  </TableRow>
                ) : null}
                {items.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="font-medium">
                      {i.name}
                      {i.modifierGroupIds.length > 0 ? (
                        <div className="text-xs font-normal text-muted-foreground">
                          {i.modifierGroupIds.length} modifier group
                          {i.modifierGroupIds.length === 1 ? '' : 's'}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>{formatMoney(i.basePriceMinor)}</TableCell>
                    <TableCell>{taxName.get(i.taxCategoryId)}</TableCell>
                    <TableCell>{i.stationId ? stationName.get(i.stationId) : '—'}</TableCell>
                    <TableCell>
                      {i.isActive ? (
                        <StatusPill tone="success">On menu</StatusPill>
                      ) : (
                        <StatusPill>Archived</StatusPill>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <ItemSheet menu={menu} businessId={businessId} item={i} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        );
      })}
    </>
  );
}
