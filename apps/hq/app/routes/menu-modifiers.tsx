import type { ModifierGroup } from '@tably/domain';
import {
  Badge,
  Button,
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
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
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
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/menu-modifiers';

export const meta: Route.MetaFunction = () => [{ title: 'Modifiers · Tably HQ' }];

export const handle: PageHandle = { section: 'Menus', title: 'Modifiers' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadMenuContext(request, context);
}

interface OptionRow {
  key: string;
  id?: string;
  name: string;
  price: string;
  isActive: boolean;
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const businessId = String(form.get('businessId') ?? '');
  let rows: OptionRow[];
  try {
    rows = JSON.parse(String(form.get('options') ?? '[]')) as OptionRow[];
  } catch {
    return fail('Could not read the options');
  }
  const options = [];
  for (const r of rows.filter((r) => r.name.trim() !== '')) {
    const delta = parseMajor(r.price || '0', 'USD', { allowNegative: true });
    if (delta === null) return fail(`“${r.name}” needs a price like 1.50 (or 0)`);
    options.push({
      id: r.id,
      name: r.name.trim(),
      priceDeltaMinor: delta,
      isActive: r.isActive,
    });
  }
  const body = {
    name: String(form.get('name') ?? '').trim(),
    minSelect: Number(form.get('minSelect')),
    maxSelect: Number(form.get('maxSelect')),
    isActive: form.get('isActive') === 'on',
    options,
  };
  const result = id
    ? await api(context, `/modifier-groups/${id}`, { method: 'PUT', body })
    : await api(context, `/businesses/${businessId}/modifier-groups`, { method: 'POST', body });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

let counter = 0;
const rowKey = () => `row-${++counter}`;

function GroupForm({
  businessId,
  group,
  onSaved,
}: {
  businessId: string;
  group?: ModifierGroup;
  onSaved: () => void;
}) {
  const fetcher = useFetcher<typeof action>();
  const [seen, setSeen] = useState(fetcher.data);
  if (fetcher.data !== seen) {
    setSeen(fetcher.data);
    if (fetcher.data?.ok) onSaved();
  }
  const [rows, setRows] = useState<OptionRow[]>(() =>
    group
      ? group.options.map((o) => ({
          key: o.id,
          id: o.id,
          name: o.name,
          price: toMajor(o.priceDeltaMinor),
          isActive: o.isActive,
        }))
      : [{ key: 'first', name: '', price: '0.00', isActive: true }],
  );
  const update = (key: string, patch: Partial<OptionRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const k = group?.id ?? 'new';
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="id" value={group?.id ?? ''} />
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="options" value={JSON.stringify(rows)} />
      <TextField
        id={`gname-${k}`}
        name="name"
        label="Group name"
        defaultValue={group?.name}
        required
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField
          id={`min-${k}`}
          name="minSelect"
          type="number"
          min={0}
          label="Minimum choices"
          hint="0 = optional"
          defaultValue={group?.minSelect ?? 0}
          required
        />
        <TextField
          id={`max-${k}`}
          name="maxSelect"
          type="number"
          min={1}
          label="Maximum choices"
          defaultValue={group?.maxSelect ?? 1}
          required
        />
      </div>
      <fieldset className="grid gap-1">
        <legend className="text-sm font-medium">Options</legend>
        {rows.map((r, i) => (
          <div key={r.key} className="grid grid-cols-[1fr_6rem_auto] items-center gap-1">
            <input
              aria-label={`Option ${i + 1} name`}
              placeholder="Name"
              value={r.name}
              onChange={(e) => update(r.key, { name: e.target.value })}
              className="h-5 rounded-md border bg-surface px-1.5 text-sm"
            />
            <input
              aria-label={`Option ${i + 1} price change`}
              placeholder="+0.00"
              inputMode="decimal"
              value={r.price}
              onChange={(e) => update(r.key, { price: e.target.value })}
              className="h-5 rounded-md border bg-surface px-1.5 text-sm"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Remove option ${i + 1}`}
              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            setRows((rs) => [...rs, { key: rowKey(), name: '', price: '0.00', isActive: true }])
          }
        >
          <Plus aria-hidden /> Add option
        </Button>
      </fieldset>
      <label className="flex items-center gap-1 text-sm">
        <input
          type="checkbox"
          name="isActive"
          defaultChecked={group?.isActive ?? true}
          className="size-2 accent-primary"
        />
        Active
      </label>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <Button type="submit" disabled={fetcher.state !== 'idle'}>
        {group ? 'Save group' : 'Add group'}
      </Button>
    </fetcher.Form>
  );
}

function GroupSheet({ businessId, group }: { businessId: string; group?: ModifierGroup }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {group ? (
          <Button variant="ghost" size="sm" aria-label={`Edit ${group.name}`}>
            <Pencil aria-hidden /> Edit
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden /> Add group
          </Button>
        )}
      </SheetTrigger>
      <SheetContent
        title={group ? group.name : 'New modifier group'}
        description="Price changes are added to the item price (use a minus for a discount)."
      >
        {open ? (
          <GroupForm businessId={businessId} group={group} onSaved={() => setOpen(false)} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export default function MenuModifiers({ loaderData }: Route.ComponentProps) {
  const { menu, businessId, businessName } = loaderData;
  return (
    <>
      <PageHeader
        description={`Modifier groups for ${businessName}.`}
        actions={<GroupSheet businessId={businessId} />}
      />
      <MenuTabs />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Group</TableHead>
            <TableHead>Rule</TableHead>
            <TableHead>Options</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {menu.modifierGroups.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground">
                No modifier groups yet.
              </TableCell>
            </TableRow>
          ) : null}
          {menu.modifierGroups.map((g) => (
            <TableRow key={g.id}>
              <TableCell className="font-medium">{g.name}</TableCell>
              <TableCell>
                {g.minSelect === 0 ? 'Optional' : `Choose ${g.minSelect}`}
                {g.maxSelect > 1 ? `, up to ${g.maxSelect}` : ''}
              </TableCell>
              <TableCell className="flex flex-wrap gap-0.5">
                {g.options
                  .filter((o) => o.isActive)
                  .map((o) => (
                    <Badge key={o.id}>
                      {o.name}
                      {o.priceDeltaMinor !== 0 ? ` ${formatMoney(o.priceDeltaMinor)}` : ''}
                    </Badge>
                  ))}
              </TableCell>
              <TableCell>
                {g.isActive ? (
                  <StatusPill tone="success">Active</StatusPill>
                ) : (
                  <StatusPill>Archived</StatusPill>
                )}
              </TableCell>
              <TableCell className="text-right">
                <GroupSheet businessId={businessId} group={g} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
