import {
  beyondAccess,
  OWNER_ONLY_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_NEEDS,
  permissionLabel,
  withNeeded,
  type Permission,
  type Role,
  type RolesPage,
} from '@tably/domain';
import {
  Badge,
  Button,
  Card,
  Modal,
  ModalContent,
  ModalTrigger,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Copy, Eye, Pencil, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useFetcher } from 'react-router';
import {
  fail,
  Field,
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { DialogButtons } from '../components/money-bar';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff-roles';

export const meta: Route.MetaFunction = () => [{ title: 'Roles · Tably HQ' }];
export const handle: PageHandle = { section: 'Staff', title: 'Roles' };

export async function loader({ context }: Route.LoaderArgs) {
  return apiOrThrow<RolesPage>(context, '/roles');
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const id = text(form, 'id');
  if (id && !/^[0-9a-f-]{36}$/.test(id)) return fail('Something went wrong');
  if (text(form, 'intent') === 'delete') return send(context, `/roles/${id}`, undefined, 'DELETE');
  const body = { name: text(form, 'name'), permissions: form.getAll('permission').map(String) };
  return id
    ? send(context, `/roles/${id}`, body, 'PUT')
    : send(context, '/roles', { ...body, copyOf: text(form, 'copyOf') });
}

const errorOf = (r: ActionResult | undefined) => (r && !r.ok ? r.error : null);

/** What a role copied from this one starts with: everything but being an owner. */
const startOf = (role: Role | undefined) =>
  withNeeded(role?.permissions ?? []).filter((p) => !OWNER_ONLY_PERMISSIONS.includes(p));

/** Ticks for everything a role may do. What one needs is ticked with it, and goes with it. */
function Permissions({
  value,
  onChange,
  mine,
}: {
  value: readonly Permission[];
  onChange?: (next: Permission[]) => void;
  mine: readonly string[];
}) {
  const toggle = (key: Permission, on: boolean) =>
    onChange?.(
      on
        ? withNeeded([...value, key])
        : value.filter((p) => p !== key && PERMISSION_NEEDS[p] !== key),
    );
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {PERMISSION_GROUPS.map((g) => (
        <fieldset key={g.label} className="grid content-start gap-1 rounded-lg border p-2">
          <legend className="px-0.5 text-body font-medium">{g.label}</legend>
          {g.items.map((p) => (
            <label key={p.key} className="flex items-start gap-1 text-body">
              <input
                type="checkbox"
                name="permission"
                value={p.key}
                checked={value.includes(p.key)}
                disabled={!onChange || beyondAccess([p.key], mine).length > 0}
                onChange={(e) => toggle(p.key, e.target.checked)}
                className="mt-0.25 size-2 accent-primary"
              />
              <span>
                {p.label}
                {p.hint ? (
                  <span className="block text-body-sm text-muted-foreground">{p.hint}</span>
                ) : null}
              </span>
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

function RoleForm({
  roles,
  role,
  from,
  onResult,
}: {
  roles: readonly Role[];
  role?: Role;
  from?: Role;
  onResult: ReturnType<typeof useFetcher<ActionResult>>;
}) {
  const mine = usePermissions();
  const five = roles.filter((r) => r.isSystem);
  const [copyOf, setCopyOf] = useState((from ?? five.find((r) => r.key === 'staff'))?.key ?? '');
  const [value, setValue] = useState(() =>
    role ? withNeeded(role.permissions) : startOf(five.find((r) => r.key === copyOf)),
  );
  return (
    <onResult.Form method="post" className="grid gap-2">
      {role ? <input type="hidden" name="id" value={role.id} /> : null}
      <div className="grid items-start gap-2 md:grid-cols-2">
        <TextField
          id="role-name"
          name="name"
          label="Name"
          defaultValue={role?.name}
          placeholder="Shift lead"
          minLength={2}
          maxLength={40}
          autoComplete="off"
          required
        />
        {role ? null : (
          <Field label="Copy of" htmlFor="role-copy" hint="Changing this sets the ticks again">
            <select
              id="role-copy"
              name="copyOf"
              className={selectClass}
              value={copyOf}
              onChange={(e) => {
                setCopyOf(e.target.value);
                setValue(startOf(five.find((r) => r.key === e.target.value)));
              }}
            >
              {five.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      <Permissions value={value} onChange={setValue} mine={mine} />
      <FormError message={errorOf(onResult.data)} />
      <DialogButtons busy={onResult.state !== 'idle'} disabled={value.length === 0}>
        {role ? 'Save' : 'Create role'}
      </DialogButtons>
    </onResult.Form>
  );
}

function RoleDialog({
  roles,
  role,
  from,
  children,
}: {
  roles: readonly Role[];
  /** The role to change; without it, a new one. */
  role?: Role;
  from?: Role;
  children: ReactNode;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>{children}</ModalTrigger>
      <ModalContent
        className="max-w-100"
        title={role ? `Edit ${role.name}` : 'New role'}
        description={
          role && role.people > 0
            ? `Counts at once for the ${role.people === 1 ? 'person' : `${role.people} people`} with this role. A location with a Relay follows as soon as its Relay hears from HQ.`
            : 'Copy one of the five, then choose what it may do. No role but Owner can add owners or roles.'
        }
      >
        <RoleForm roles={roles} role={role} from={from} onResult={fetcher} />
      </ModalContent>
    </Modal>
  );
}

function ViewRole({ role }: { role: Role }) {
  return (
    <Modal>
      <ModalTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`See ${role.name}`}>
          <Eye aria-hidden /> See
        </Button>
      </ModalTrigger>
      <ModalContent
        className="max-w-100"
        title={role.name}
        description={
          role.key === 'owner'
            ? 'May do everything, and alone adds owners and roles. It never changes.'
            : role.isSystem
              ? 'Comes with Tably and does not change.'
              : undefined
        }
      >
        <Permissions value={role.permissions as Permission[]} mine={[]} />
      </ModalContent>
    </Modal>
  );
}

function DeleteRole({ role }: { role: Role }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`Delete ${role.name}`}>
          Delete
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Delete ${role.name}?`}
        description={
          role.people > 0
            ? `${role.people === 1 ? 'One person has' : `${role.people} people have`} this role. Give them another first, also those who no longer work here.`
            : 'Nobody has this role.'
        }
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="delete" />
          <input type="hidden" name="id" value={role.id} />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'} disabled={role.people > 0}>
            Delete role
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** "Use the tablets, Take payments and 3 more" */
function summary(role: Role): string {
  if (role.key === 'owner') return 'Everything';
  const known = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.key)).filter((k) =>
    role.permissions.includes(k),
  );
  const first = known.slice(0, 3).map(permissionLabel).join(', ');
  return known.length > 3 ? `${first} and ${known.length - 3} more` : first;
}

export default function StaffRolesPage({ loaderData }: Route.ComponentProps) {
  const { roles, canEdit, oldRelays } = loaderData;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="What people may do in HQ and on the tablets."
        actions={
          canEdit ? (
            <RoleDialog roles={roles}>
              <Button>
                <Plus aria-hidden /> New role
              </Button>
            </RoleDialog>
          ) : null
        }
      />
      <StaffTabs />
      {oldRelays.length > 0 ? (
        <p className="rounded-lg border border-warning bg-warning-soft px-2 py-1 text-body">
          The Relay at {oldRelays.join(', ')} needs its next version for all of this. Until then
          anybody who may use the tablets there can take payments, and a changed role counts from
          the next PIN sign-in (within 15 minutes).
        </p>
      ) : null}
      <Card className="overflow-hidden p-0">
        <Table aria-label="Roles">
          <TableHeader>
            <TableRow>
              <TableHead>Role</TableHead>
              <TableHead>May do</TableHead>
              <TableHead className="text-right">People</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {roles.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="py-1">
                  <Badge tone={r.key === 'owner' ? 'primary' : 'neutral'}>{r.name}</Badge>
                  <span className="mt-0.25 block text-body-sm text-muted-foreground">
                    {r.isSystem
                      ? 'Comes with Tably'
                      : `Copied from ${r.copiedFrom ?? 'another role'} · changed by ${r.updatedByName ?? 'an owner'}`}
                  </span>
                </TableCell>
                <TableCell>{summary(r)}</TableCell>
                <TableCell className="text-right tabular-nums">{r.people}</TableCell>
                <TableCell>
                  <span className="flex justify-end gap-0.5">
                    <ViewRole role={r} />
                    {canEdit && r.isSystem ? (
                      <RoleDialog roles={roles} from={r}>
                        <Button size="sm" variant="ghost" aria-label={`Copy ${r.name}`}>
                          <Copy aria-hidden /> Copy
                        </Button>
                      </RoleDialog>
                    ) : null}
                    {canEdit && !r.isSystem ? (
                      <>
                        <RoleDialog
                          roles={roles}
                          role={r}
                          key={JSON.stringify([r.name, r.permissions])}
                        >
                          <Button size="sm" variant="ghost" aria-label={`Edit ${r.name}`}>
                            <Pencil aria-hidden /> Edit
                          </Button>
                        </RoleDialog>
                        <DeleteRole role={r} />
                      </>
                    ) : null}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <p className="text-body-sm text-muted-foreground">
        Nobody can give a role that may do more than they may themselves.
        {canEdit ? '' : ' Roles are made and changed by owners.'}
      </p>
    </div>
  );
}
