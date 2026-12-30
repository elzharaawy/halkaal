import { foodCostPpm, FOOD_COST_TARGET_PPM, PHOTO_TYPES, type MenuItem } from '@tably/domain';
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
import { useEffect, useRef, useState } from 'react';
import { Link, useFetcher, useLocation, useSearchParams } from 'react-router';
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
import { send } from '../lib/bank.server';
import { loadMenuContext, loadRecipeCosts } from '../lib/menu.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { shrinkInput } from '../lib/photo';
import { PHOTO_TOO_LARGE, photoOf } from '../lib/photo.server';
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
  const photo = await photoOf(form);
  if (photo === null) return fail(PHOTO_TOO_LARGE);
  const result = id
    ? await api<{ id: string }>(context, `/menu-items/${id}`, { method: 'PATCH', body })
    : await api<{ id: string }>(context, `/businesses/${text(form, 'businessId')}/menu-items`, {
        method: 'POST',
        body,
      });
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  const path = `/menu-items/${result.data.id}/photo`;
  const saved = photo
    ? await send(context, path, { photo }, 'PUT')
    : form.get('removePhoto') === 'yes'
      ? await send(context, path, undefined, 'DELETE')
      : { ok: true as const };
  // The item is saved either way: said as such, so nobody adds it a second time.
  return saved.ok
    ? { ok: true }
    : { ok: true, message: `${body.name} is saved, but not its photo: ${saved.error}` };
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
  onSaved: (message: string | null) => void;
}) {
  const fetcher = useFetcher<typeof action>();
  const [seen, setSeen] = useState(fetcher.data);
  if (fetcher.data !== seen) {
    setSeen(fetcher.data);
    if (fetcher.data?.ok) onSaved(fetcher.data.message ?? null);
  }
  const [shrinking, setShrinking] = useState(false);
  const key = item?.id ?? 'new';
  const activeGroups = menu.modifierGroups.filter((g) => g.isActive);
  return (
    <fetcher.Form method="post" encType="multipart/form-data" className="grid gap-2">
      <input type="hidden" name="id" value={item?.id ?? ''} />
      <input type="hidden" name="businessId" value={businessId} />
      <PhotoField photoId={item?.photoId ?? null} onBusy={setShrinking} />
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
            defaultValue={item?.taxCategoryId ?? menu.defaultTaxCategoryId ?? undefined}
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
      <Button type="submit" disabled={fetcher.state !== 'idle' || shrinking}>
        {fetcher.state !== 'idle' ? 'Saving…' : item ? 'Save item' : 'Add item'}
      </Button>
    </fetcher.Form>
  );
}

/** The item's photo: choose one, see it, or take it off. Kept with the rest of the form. */
function PhotoField({
  photoId,
  onBusy,
}: {
  photoId: string | null;
  onBusy: (busy: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [removed, setRemoved] = useState(false);
  useEffect(() => () => (chosen ? URL.revokeObjectURL(chosen) : undefined), [chosen]);
  const shown = chosen ?? (photoId && !removed ? `/photos/${photoId}?size=full` : null);
  return (
    <div className="grid gap-1">
      <input type="hidden" name="removePhoto" value={removed && !chosen ? 'yes' : ''} />
      {shown ? (
        <img
          src={shown}
          alt="The item's photo"
          className="aspect-[4/3] w-full rounded-lg bg-muted object-cover"
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-1">
        <Button asChild variant="outline" size="sm">
          <label className="cursor-pointer focus-within:ring-2 focus-within:ring-primary">
            <ImageIcon aria-hidden />
            {shown ? 'Change photo' : 'Add a photo'}
            <input
              ref={input}
              type="file"
              name="photo"
              aria-label="Photo"
              className="sr-only"
              accept={PHOTO_TYPES.join(',')}
              onChange={(e) => {
                const picked = e.currentTarget;
                const file = picked.files?.[0];
                setChosen(file ? URL.createObjectURL(file) : null);
                if (!file) return;
                onBusy(true);
                void shrinkInput(picked).finally(() => onBusy(false));
              }}
            />
          </label>
        </Button>
        {shown ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              if (input.current) input.current.value = '';
              setChosen(null);
              setRemoved(true);
            }}
          >
            Remove photo
          </Button>
        ) : null}
        <span className="text-caption text-muted-foreground">JPEG, PNG or WebP, up to 5 MB</span>
      </div>
    </div>
  );
}

function EditPanel({
  menu,
  businessId,
  item,
  categoryId,
  onClose,
  onSaved,
}: {
  menu: Menu;
  businessId: string;
  item?: MenuItem;
  categoryId?: string;
  onClose: () => void;
  onSaved: (message: string | null) => void;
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
          onSaved={onSaved}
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
  // Not every ingredient has a cost: what is known is the least it can be, and says nothing about the margin.
  if (!cost.complete)
    return (
      <span className="text-caption tabular-nums text-muted-foreground">
        {cost.costMinor > 0 ? `Cost ${formatMoney(cost.costMinor)}+ · ` : ''}some costs unknown
      </span>
    );
  const share = foodCostPpm(cost.costMinor, priceMinor);
  const high = share !== null && share > FOOD_COST_TARGET_PPM;
  return (
    <span
      className={`text-caption tabular-nums ${high ? 'text-warning' : 'text-muted-foreground'}`}
    >
      Cost {formatMoney(cost.costMinor)} · margin {formatMoney(priceMinor - cost.costMinor)}
      {share === null ? '' : ` · ${shareText(share)}`}
    </span>
  );
}

/** `?item=<id>` (HQ's search) opens that item; opening it again later does so too, hence the visit in the key. */
export default function MenuItems({ loaderData }: Route.ComponentProps) {
  const [params] = useSearchParams();
  const { key: visit } = useLocation();
  const asked = params.get('item');
  const item = loaderData.menu.items.find((i) => i.id === asked);
  return (
    <MenuBuilder key={item ? `${item.id}-${visit}` : ''} loaderData={loaderData} opened={item} />
  );
}

function MenuBuilder({
  loaderData,
  opened,
}: Pick<Route.ComponentProps, 'loaderData'> & { opened: MenuItem | undefined }) {
  const { menu, businessId, businessName, costs } = loaderData;
  const costOf = new Map(costs.map((c) => [c.menuItemId, c]));
  const canAdd = menu.categories.length > 0 && menu.taxCategories.length > 0;
  const [categoryId, setCategoryId] = useState(
    opened?.categoryId ?? menu.categories[0]?.id ?? null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(opened?.id ?? null);
  const panel = useRef<HTMLDivElement>(null);
  // Below the list on a narrow window: bring it into view.
  const openedId = opened?.id;
  useEffect(() => {
    if (openedId) panel.current?.scrollIntoView({ block: 'nearest' });
  }, [openedId]);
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
      <FormError message={notice} />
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
                {i.photoId ? (
                  <img
                    src={`/photos/${i.photoId}`}
                    alt=""
                    loading="lazy"
                    className="h-12 w-full bg-muted object-cover"
                  />
                ) : (
                  <span className="flex h-12 items-center justify-center bg-muted">
                    <ImageIcon className="size-2.5 text-muted-foreground" aria-hidden />
                  </span>
                )}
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

        <div ref={panel} className="lg:col-span-2 xl:col-span-1">
          {editing ? (
            <EditPanel
              menu={menu}
              businessId={businessId}
              item={editItem}
              categoryId={category?.id}
              onClose={() => setEditing(null)}
              onSaved={(message) => {
                setEditing(null);
                setNotice(message);
              }}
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
