import { foodCostPpm, FOOD_COST_TARGET_PPM, type MenuItem } from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusPill,
} from '@tably/ui';
import { ImageIcon, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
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
import { loadMenuContext, loadRecipeCosts } from '../lib/menu.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { recipePath, shareText } from '../lib/recipes';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/menu';

export const meta: Route.MetaFunction = () => [{ title: 'Menu · Tably HQ' }];

export const handle: PageHandle = { section: 'Menus', title: 'Menu builder' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadMenuContext(request, context);
  const costs = await loadRecipeCosts(context, data.businessId, data.locationId);
  return { ...data, costs };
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
    online: form.get('online') === 'on',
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
  categoryId,
  onSaved,
}: {
  menu: Menu;
  businessId: string;
  item?: MenuItem;
  categoryId?: string;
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
          <Select
            name="categoryId"
            defaultValue={item?.categoryId ?? categoryId ?? menu.categories[0]?.id}
          >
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
                className="size-2 accent-primary"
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
          className="size-2 accent-primary"
        />
        On the menu (untick to archive)
      </label>
      <label className="flex items-center gap-1 text-sm">
        <input
          type="checkbox"
          name="online"
          defaultChecked={item?.online ?? true}
          className="size-2 accent-primary"
        />
        Shown on the storefront
      </label>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <Button type="submit" disabled={fetcher.state !== 'idle'}>
        {fetcher.state !== 'idle' ? 'Saving…' : item ? 'Save item' : 'Add item'}
      </Button>
    </fetcher.Form>
  );
}

function EditPanel({
  menu,
  businessId,
  item,
  categoryId,
  onClose,
}: {
  menu: Menu;
  businessId: string;
  item?: MenuItem;
  categoryId?: string;
  onClose: () => void;
}) {
  return (
    <Card aria-label={item ? `Edit ${item.name}` : 'New item'} role="region">
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>{item ? 'Edit item' : 'New item'}</CardTitle>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </CardHeader>
      <CardContent className="grid gap-2">
        {item ? (
          <Button asChild variant="outline">
            <Link to={recipePath('menu_item', item.id)}>Recipe and cost</Link>
          </Button>
        ) : null}
        <ItemForm
          key={item?.id ?? `new-${categoryId}`}
          menu={menu}
          businessId={businessId}
          item={item}
          categoryId={categoryId}
          onSaved={onClose}
        />
      </CardContent>
    </Card>
  );
}

/** Cost per portion and margin on an item card (design: menu list with recipe costs). */
function ItemCost({
  cost,
  priceMinor,
}: {
  cost: { costMinor: number; complete: boolean } | undefined;
  priceMinor: number;
}) {
  if (!cost) return <span className="text-caption text-muted-foreground">No recipe</span>;
  const share = foodCostPpm(cost.costMinor, priceMinor);
  const high = share !== null && share > FOOD_COST_TARGET_PPM;
  return (
    <span
      className={`text-caption tabular-nums ${high ? 'text-warning' : 'text-muted-foreground'}`}
    >
      Cost {formatMoney(cost.costMinor)}
      {cost.complete ? '' : '+'} · margin {formatMoney(priceMinor - cost.costMinor)}
      {share === null ? '' : ` · ${shareText(share)}`}
    </span>
  );
}

export default function MenuItems({ loaderData }: Route.ComponentProps) {
  const { menu, businessId, businessName, costs } = loaderData;
  const costOf = new Map(costs.map((c) => [c.menuItemId, c]));
  const canAdd = menu.categories.length > 0 && menu.taxCategories.length > 0;
  const [categoryId, setCategoryId] = useState(menu.categories[0]?.id ?? null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const category = menu.categories.find((c) => c.id === categoryId) ?? menu.categories[0];
  const items = menu.items.filter((i) => i.categoryId === category?.id);
  const editItem = menu.items.find((i) => i.id === editing);
  const stationName = new Map(menu.stations.map((s) => [s.id, s.name]));
  return (
    <>
      <PageHeader
        description={`Items sold by ${businessName}. Prices are before tax; sales tax is added at checkout.`}
      />
      <MenuTabs />
      {!canAdd ? (
        <p className="text-muted-foreground">
          Create at least one category and one tax rate under “Categories & tax” first.
        </p>
      ) : null}
      <div className="grid items-start gap-3 lg:grid-cols-[224px_minmax(0,1fr)] xl:grid-cols-[224px_minmax(0,1fr)_400px]">
        <Card>
          <CardHeader className="flex-row items-center justify-between pb-1">
            <CardTitle className="text-body-lg">Categories</CardTitle>
            <Button asChild variant="ghost" size="icon" aria-label="Manage categories">
              <Link to="/menu/setup">
                <Plus className="text-primary" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="px-1.5">
            <nav aria-label="Categories" className="grid gap-0.5">
              {menu.categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-current={c.id === category?.id ? 'true' : undefined}
                  onClick={() => setCategoryId(c.id)}
                  className="flex h-4.5 items-center justify-between rounded-md px-1.5 text-left text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[current=true]:bg-primary-soft aria-[current=true]:font-medium aria-[current=true]:text-primary"
                >
                  <span className="truncate">
                    {c.name}
                    {!c.isActive ? (
                      <span className="text-muted-foreground"> · archived</span>
                    ) : null}
                  </span>
                  <span className="text-caption tabular-nums text-muted-foreground">
                    {menu.items.filter((i) => i.categoryId === c.id).length}
                  </span>
                </button>
              ))}
            </nav>
          </CardContent>
        </Card>

        <section aria-label={category?.name ?? 'Items'} className="grid gap-2">
          <div className="flex items-center justify-between">
            <h2 className="text-body-lg font-semibold">
              {category?.name ?? 'Items'} · {items.length} item{items.length === 1 ? '' : 's'}
            </h2>
            {canAdd ? (
              <Button variant="outline" onClick={() => setEditing('new')}>
                <Plus aria-hidden /> Add item
              </Button>
            ) : null}
          </div>
          {items.length === 0 ? (
            <p className="text-muted-foreground">No items in this category.</p>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-1.5">
            {items.map((i) => (
              <button
                key={i.id}
                type="button"
                aria-pressed={editing === i.id}
                onClick={() => setEditing(i.id)}
                className="flex flex-col overflow-hidden rounded-lg border bg-surface text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-2 aria-pressed:border-primary"
              >
                <span className="flex h-12 items-center justify-center bg-muted">
                  <ImageIcon className="size-2.5 text-muted-foreground" aria-hidden />
                </span>
                <span className="grid gap-0.25 p-1.5">
                  <span className="font-medium">{i.name}</span>
                  <span className="flex items-center justify-between gap-1">
                    <span className="font-medium tabular-nums">
                      {formatMoney(i.basePriceMinor)}
                    </span>
                    {i.isActive ? (
                      <span className="truncate text-caption text-muted-foreground">
                        {i.stationId ? stationName.get(i.stationId) : 'No station'}
                        {i.online ? '' : ' · Not online'}
                      </span>
                    ) : (
                      <StatusPill>Archived</StatusPill>
                    )}
                  </span>
                  <ItemCost cost={costOf.get(i.id)} priceMinor={i.basePriceMinor} />
                  {i.modifierGroupIds.length > 0 ? (
                    <span className="text-caption text-muted-foreground">
                      {i.modifierGroupIds.length} modifier group
                      {i.modifierGroupIds.length === 1 ? '' : 's'}
                    </span>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        </section>

        <div className="lg:col-span-2 xl:col-span-1">
          {editing ? (
            <EditPanel
              menu={menu}
              businessId={businessId}
              item={editItem}
              categoryId={category?.id}
              onClose={() => setEditing(null)}
            />
          ) : (
            <Card>
              <CardContent className="pt-3 text-muted-foreground">
                Choose an item to edit it, or add a new one.
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
