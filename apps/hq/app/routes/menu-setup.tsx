import { MAX_COURSE, percentToPpm, ppmToPercent } from '@tably/domain';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, StatusPill } from '@tably/ui';
import { useFetcher } from 'react-router';
import {
  FormError,
  MenuTabs,
  PageHeader,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { api } from '../lib/api.server';
import { loadMenuContext } from '../lib/menu.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/menu-setup';

export const meta: Route.MetaFunction = () => [{ title: 'Categories & tax · Tably HQ' }];

export const handle: PageHandle = { section: 'Menus', title: 'Categories & tax' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadMenuContext(request, context);
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

const PATHS = {
  tax: { create: 'tax-categories', edit: 'tax-categories' },
  station: { create: 'stations', edit: 'stations' },
  category: { create: 'menu-categories', edit: 'menu-categories' },
} as const;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (text(form, 'kind') === 'courses') {
    const names = form.getAll('courseName').map((v) => String(v).trim());
    while (names.length > 0 && names.at(-1) === '') names.pop();
    if (names.length === 0) return fail('Name at least one course');
    if (names.includes('')) return fail('Fill the gaps: courses are numbered without holes');
    const result = await api(context, `/businesses/${text(form, 'businessId')}/course-names`, {
      method: 'PUT',
      body: { courseNames: names },
    });
    return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
  }
  const kind = text(form, 'kind') as keyof typeof PATHS;
  const paths = PATHS[kind];
  if (!paths) return fail('Unknown action');
  const id = text(form, 'id');
  const body: Record<string, unknown> = { name: text(form, 'name') };
  if (kind === 'tax') {
    const raw = text(form, 'percent');
    const pct = Number(raw);
    if (
      raw === '' ||
      !Number.isFinite(pct) ||
      pct < 0 ||
      pct > 100 ||
      !/^\d+(\.\d{1,4})?$/.test(raw)
    )
      return fail('Rate must be between 0% and 100%, like 8.875');
    body.ratePpm = percentToPpm(pct);
  }
  if (id) body.isActive = form.get('isActive') === 'on';
  if (id && kind === 'category') body.isAlcohol = form.get('isAlcohol') === 'on';
  const result = id
    ? await api(context, `/${paths.edit}/${id}`, { method: 'PATCH', body })
    : await api(context, `/businesses/${text(form, 'businessId')}/${paths.create}`, {
        method: 'POST',
        body,
      });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

function EditRow({
  kind,
  id,
  name,
  isActive,
  percent,
  isAlcohol,
}: {
  kind: keyof typeof PATHS;
  id: string;
  name: string;
  isActive: boolean;
  percent?: number;
  /** Categories: a discount only takes money off alcohol when it says so. */
  isAlcohol?: boolean;
}) {
  const fetcher = useFetcher<typeof action>();
  return (
    <fetcher.Form method="post" className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={id} />
      <input
        aria-label={`Name of ${name}`}
        name="name"
        defaultValue={name}
        required
        className="h-5 min-w-0 flex-1 rounded-md border bg-surface px-1.5 text-sm"
      />
      {percent !== undefined ? (
        <input
          aria-label={`Rate of ${name} (%)`}
          name="percent"
          defaultValue={percent}
          inputMode="decimal"
          className="h-5 w-8 rounded-md border bg-surface px-1.5 text-sm"
        />
      ) : null}
      {isAlcohol !== undefined ? (
        <label className="flex items-center gap-0.5 text-xs">
          <input
            type="checkbox"
            name="isAlcohol"
            defaultChecked={isAlcohol}
            className="size-2 accent-primary"
          />
          Alcohol
        </label>
      ) : null}
      <label className="flex items-center gap-0.5 text-xs">
        <input
          type="checkbox"
          name="isActive"
          defaultChecked={isActive}
          className="size-2 accent-primary"
        />
        Active
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={fetcher.state !== 'idle'}>
        Save
      </Button>
      {fetcher.data && !fetcher.data.ok ? (
        <div className="w-full">
          <FormError message={fetcher.data.error} />
        </div>
      ) : null}
      {fetcher.data?.ok && fetcher.state === 'idle' ? (
        <StatusPill tone="success">Saved</StatusPill>
      ) : null}
    </fetcher.Form>
  );
}

function AddRow({
  kind,
  businessId,
  label,
}: {
  kind: keyof typeof PATHS;
  businessId: string;
  label: string;
}) {
  const fetcher = useFetcher<typeof action>();
  return (
    <fetcher.Form
      key={fetcher.data?.ok ? 'reset' : 'form'}
      method="post"
      className="grid gap-1 border-t pt-2"
    >
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="businessId" value={businessId} />
      <div className="flex items-end gap-1">
        <div className="flex-1">
          <TextField id={`add-${kind}`} name="name" label={label} required />
        </div>
        {kind === 'tax' ? (
          <div className="w-10">
            <TextField
              id="add-percent"
              name="percent"
              label="Rate %"
              inputMode="decimal"
              required
            />
          </div>
        ) : null}
        <Button type="submit" disabled={fetcher.state !== 'idle'}>
          Add
        </Button>
      </div>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
    </fetcher.Form>
  );
}

function CoursesCard({ businessId, names }: { businessId: string; names: string[] }) {
  const fetcher = useFetcher<typeof action>();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Courses</CardTitle>
        <p className="text-body text-muted-foreground">
          Terminals offer these in order; tickets on the kitchen display are grouped by them.
        </p>
      </CardHeader>
      <CardContent>
        <fetcher.Form method="post" className="grid gap-1">
          <input type="hidden" name="kind" value="courses" />
          <input type="hidden" name="businessId" value={businessId} />
          {Array.from({ length: MAX_COURSE }, (_, i) => (
            <label key={i} className="flex items-center gap-1">
              <span className="w-8 shrink-0 text-body text-muted-foreground">Course {i + 1}</span>
              <Input
                name="courseName"
                aria-label={`Course ${i + 1} name`}
                defaultValue={names[i] ?? ''}
                placeholder={i < names.length ? undefined : 'Not used'}
                maxLength={40}
              />
            </label>
          ))}
          <div className="flex items-center gap-1 pt-1">
            <Button type="submit" size="sm" variant="outline" disabled={fetcher.state !== 'idle'}>
              Save courses
            </Button>
            {fetcher.data?.ok && fetcher.state === 'idle' ? (
              <StatusPill tone="success">Saved</StatusPill>
            ) : null}
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

export default function MenuSetup({ loaderData }: Route.ComponentProps) {
  const { menu, businessId, businessName } = loaderData;
  return (
    <>
      <PageHeader description={`Setup for ${businessName}.`} />
      <MenuTabs />
      <div className="grid gap-2 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Categories</CardTitle>
            <p className="text-body text-muted-foreground">
              Mark the ones that sell alcohol: discounts skip them unless you turn alcohol on.
            </p>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            {menu.categories.map((c) => (
              <EditRow
                key={c.id}
                kind="category"
                id={c.id}
                name={c.name}
                isActive={c.isActive}
                isAlcohol={c.isAlcohol}
              />
            ))}
            <AddRow kind="category" businessId={businessId} label="New category" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sales tax</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            {menu.taxCategories.map((t) => (
              <EditRow
                key={t.id}
                kind="tax"
                id={t.id}
                name={t.name}
                isActive={t.isActive}
                percent={ppmToPercent(t.ratePpm)}
              />
            ))}
            <AddRow kind="tax" businessId={businessId} label="New tax rate" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Kitchen stations</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            {menu.stations.map((s) => (
              <EditRow key={s.id} kind="station" id={s.id} name={s.name} isActive={s.isActive} />
            ))}
            <AddRow kind="station" businessId={businessId} label="New station" />
          </CardContent>
        </Card>
        <CoursesCard businessId={businessId} names={menu.courseNames} />
      </div>
    </>
  );
}
