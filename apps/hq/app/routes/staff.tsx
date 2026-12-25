import {
  durationLabel,
  hourlyLabel,
  type Location,
  type OnNow,
  type Role,
  type RolesPage,
  type StaffMember,
  type StaffPayRow,
} from '@tably/domain';
import {
  Badge,
  Button,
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
import { KeyRound, Plus, Settings2, Unlock } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff';

export const meta: Route.MetaFunction = () => [{ title: 'Staff · Tably HQ' }];

export const handle: PageHandle = { section: 'Staff', title: 'Staff' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const locs = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const currentLocationId =
    locs.locations.length === 1
      ? locs.locations[0]!.id
      : locs.locations.some((l) => l.id === saved)
        ? saved
        : null;
  const [staff, { roles }] = await Promise.all([
    apiOrThrow<{ staff: StaffMember[] }>(context, '/staff', {
      query: { locationId: currentLocationId },
    }),
    apiOrThrow<RolesPage>(context, '/roles'),
  ]);
  // Pay is for payroll only (plan §13 answer 12): the API refuses the rest.
  const anchor =
    locs.locations.find((l) => l.id === (currentLocationId ?? saved)) ?? locs.locations[0];
  const pay = anchor
    ? await api<{ staff: StaffPayRow[] }>(context, `/businesses/${anchor.businessId}/staff-pay`)
    : null;
  return {
    staff: staff.staff,
    roles,
    locations: locs.locations,
    currentLocationId,
    pay: pay?.ok ? pay.data.staff : null,
    onNow: currentLocationId
      ? await api<OnNow>(context, `/locations/${currentLocationId}/on-now`).then((r) =>
          r.ok ? r.data : null,
        )
      : null,
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  const id = text(form, 'id');
  let result;
  switch (intent) {
    case 'create':
      result = await api(context, '/staff', {
        method: 'POST',
        body: {
          displayName: text(form, 'displayName'),
          roleKey: text(form, 'roleKey'),
          locationId: text(form, 'locationId') || null,
          pin: text(form, 'pin') || undefined,
          email: text(form, 'email') || undefined,
          password: text(form, 'password') || undefined,
        },
      });
      break;
    case 'update':
      result = await api(context, `/staff/${id}`, {
        method: 'PATCH',
        body: {
          displayName: text(form, 'displayName'),
          roleKey: text(form, 'roleKey'),
          isActive: form.get('isActive') === 'on',
        },
      });
      break;
    case 'reset-pin':
      result = await api(context, `/staff/${id}/reset-pin`, {
        method: 'POST',
        body: { pin: text(form, 'pin') },
      });
      break;
    case 'unlock':
      result = await api(context, `/staff/${id}/unlock`, { method: 'POST' });
      break;
    default:
      return fail('Unknown action');
  }
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

/** The roles this person may give: none that may do more than they may themselves. */
function RoleSelect({
  id,
  defaultValue,
  roles,
}: {
  id: string;
  defaultValue: string;
  roles: readonly Role[];
}) {
  return (
    <Field label="Role" htmlFor={id}>
      <Select name="roleKey" defaultValue={defaultValue}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {roles
            .filter((r) => r.canGive)
            .map((r) => (
              <SelectItem key={r.key} value={r.key}>
                {r.name}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function AddStaff({
  locations,
  currentLocationId,
  roles,
}: {
  locations: Location[];
  roles: readonly Role[];
  currentLocationId: string | null;
}) {
  const fetcher = useFetcher<typeof action>({ key: 'add-staff' });
  const [open, setOpen] = useDialogState(fetcher.data);
  const busy = fetcher.state !== 'idle';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Add staff
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Add staff member"
        description="Give them a PIN for the terminal, an email and password for HQ, or both."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="create" />
          <TextField id="add-name" name="displayName" label="Name" required />
          <div className="grid grid-cols-2 gap-2">
            <RoleSelect
              id="add-role"
              defaultValue={roles.find((r) => r.key === 'staff' && r.canGive)?.key ?? ''}
              roles={roles}
            />
            <Field label="Location" htmlFor="add-location">
              <Select name="locationId" defaultValue={currentLocationId ?? locations[0]?.id}>
                <SelectTrigger id="add-location">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {locations.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <TextField
            id="add-pin"
            name="pin"
            label="Terminal PIN"
            hint="4 to 6 digits"
            inputMode="numeric"
            pattern="\d{4,6}"
            autoComplete="off"
          />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="add-email"
              name="email"
              type="email"
              label="HQ email (optional)"
              autoComplete="off"
            />
            <TextField
              id="add-password"
              name="password"
              type="password"
              label="HQ password"
              hint="At least 10 characters"
              autoComplete="new-password"
            />
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={busy}>
              {busy ? 'Adding…' : 'Add staff'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function ManageStaff({ member, roles }: { member: StaffMember; roles: readonly Role[] }) {
  const details = useFetcher<typeof action>();
  const pin = useFetcher<typeof action>();
  const unlock = useFetcher<typeof action>();
  if (!roles.some((r) => r.key === member.roleKey && r.canGive))
    return (
      <p className="text-body text-muted-foreground">
        {member.roleName} may do things you may not, so only somebody with that access can change{' '}
        {member.displayName}.
      </p>
    );
  return (
    <div className="grid gap-3">
      <details.Form method="post" className="grid gap-2">
        <input type="hidden" name="intent" value="update" />
        <input type="hidden" name="id" value={member.membershipId} />
        <TextField
          id={`n-${member.membershipId}`}
          name="displayName"
          label="Name"
          defaultValue={member.displayName}
          required
        />
        <RoleSelect id={`r-${member.membershipId}`} defaultValue={member.roleKey} roles={roles} />
        <label className="flex items-center gap-1 text-sm">
          <input
            type="checkbox"
            name="isActive"
            defaultChecked={member.isActive}
            className="size-2 accent-primary"
          />{' '}
          Active (can sign in)
        </label>
        <FormError message={details.data && !details.data.ok ? details.data.error : null} />
        {details.data?.ok && details.state === 'idle' ? (
          <p className="text-sm text-success">Saved.</p>
        ) : null}
        <Button type="submit" disabled={details.state !== 'idle'}>
          Save changes
        </Button>
      </details.Form>

      {member.locationId ? (
        <pin.Form method="post" className="grid gap-2 border-t pt-2">
          <input type="hidden" name="intent" value="reset-pin" />
          <input type="hidden" name="id" value={member.membershipId} />
          <TextField
            id={`p-${member.membershipId}`}
            name="pin"
            label="New terminal PIN"
            hint="4 to 6 digits. Also clears any lockout."
            inputMode="numeric"
            pattern="\d{4,6}"
            autoComplete="off"
            required
          />
          <FormError message={pin.data && !pin.data.ok ? pin.data.error : null} />
          {pin.data?.ok && pin.state === 'idle' ? (
            <p className="text-sm text-success">PIN changed.</p>
          ) : null}
          <Button type="submit" variant="outline" disabled={pin.state !== 'idle'}>
            <KeyRound aria-hidden /> Set PIN
          </Button>
        </pin.Form>
      ) : null}

      {member.pinLockedUntil ? (
        <unlock.Form method="post" className="grid gap-1 border-t pt-2">
          <input type="hidden" name="intent" value="unlock" />
          <input type="hidden" name="id" value={member.membershipId} />
          <p className="text-sm text-warning">
            Locked after too many wrong PINs until{' '}
            {new Date(member.pinLockedUntil).toLocaleTimeString('en-US', {
              hourCycle: 'h23',
              hour: '2-digit',
              minute: '2-digit',
            })}
            .
          </p>
          <Button type="submit" variant="outline" disabled={unlock.state !== 'idle'}>
            <Unlock aria-hidden /> Unlock PIN
          </Button>
        </unlock.Form>
      ) : null}
    </div>
  );
}

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** Who is clocked in now and who worked today at the selected location (phase 6 slice 2). */
function OnNowCard({ onNow }: { onNow: OnNow }) {
  const on = onNow.people.filter((p) => !p.clockedOutAt);
  return (
    <Table aria-label="On now">
      <TableHeader>
        <TableRow>
          <TableHead>On now ({on.length})</TableHead>
          <TableHead>Job role</TableHead>
          <TableHead>Clocked</TableHead>
          <TableHead className="text-right">Worked</TableHead>
          <TableHead>To look at</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {onNow.people.length === 0 ? (
          <TableRow>
            <TableCell colSpan={5} className="text-center text-muted-foreground">
              Nobody has clocked in this trading day.
            </TableCell>
          </TableRow>
        ) : null}
        {onNow.people.map((p) => (
          <TableRow key={p.entryId}>
            <TableCell className="font-medium">{p.name}</TableCell>
            <TableCell>{p.jobRoleName ?? 'No job role'}</TableCell>
            <TableCell className="whitespace-nowrap tabular-nums">
              {clockTime(p.clockedInAt)} – {p.clockedOutAt ? clockTime(p.clockedOutAt) : 'now'}
              {p.onBreakSince ? (
                <StatusPill tone="info" className="ml-1">
                  On a break
                </StatusPill>
              ) : null}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {durationLabel(p.workedSeconds)}
            </TableCell>
            <TableCell>
              {p.checks.map((c) => (
                <StatusPill key={c} tone="warning" className="mr-0.5">
                  {c}
                </StatusPill>
              ))}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** "Server $12.50 / h · Bartender $14.00 / h", a salary, or a prompt. */
function payLabel(p: StaffPayRow | undefined): string {
  if (!p) return 'Set up pay';
  if (p.employmentType === 'salaried' && p.salaryMinor)
    return `${(p.salaryMinor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })} / yr`;
  return (
    p.jobRoles.map((j) => `${j.name} ${hourlyLabel(j.rateMinor)}`).join(' · ') || 'No job role'
  );
}

export default function Staff({ loaderData }: Route.ComponentProps) {
  const { staff, roles, locations, currentLocationId, pay, onNow } = loaderData;
  const perms = usePermissions();
  const payOf = new Map((pay ?? []).map((p) => [p.membershipId, p]));
  const current = locations.find((l) => l.id === currentLocationId);
  return (
    <>
      <PageHeader
        description={
          current ? `People at ${current.name}.` : 'Everyone you manage, across all locations.'
        }
        actions={
          <>
            {perms.includes('payroll:run') || perms.includes('location:manage') ? (
              <Button asChild variant="outline">
                <Link to="/staff/job-roles">Job roles</Link>
              </Button>
            ) : null}
            <AddStaff locations={locations} currentLocationId={currentLocationId} roles={roles} />
          </>
        }
      />
      <StaffTabs />
      {onNow ? <OnNowCard onNow={onNow} /> : null}
      <Table aria-label="Staff">
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>Location</TableHead>
            {pay ? <TableHead>Job roles & pay</TableHead> : null}
            <TableHead>Sign-in</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {staff.length === 0 ? (
            <TableRow>
              <TableCell colSpan={pay ? 7 : 6} className="text-center text-muted-foreground">
                No staff here yet.
              </TableCell>
            </TableRow>
          ) : null}
          {staff.map((m) => (
            <TableRow key={m.membershipId}>
              <TableCell className="font-medium">
                {m.displayName}
                {m.email ? (
                  <div className="text-xs font-normal text-muted-foreground">{m.email}</div>
                ) : null}
              </TableCell>
              <TableCell>
                <Badge tone={m.roleKey === 'owner' ? 'primary' : 'neutral'}>{m.roleName}</Badge>
              </TableCell>
              <TableCell>{m.locationName ?? 'All locations'}</TableCell>
              {pay ? (
                <TableCell>
                  <Link to={`/staff/${m.membershipId}/pay`} className="hover:underline">
                    {payLabel(payOf.get(m.membershipId))}
                  </Link>
                </TableCell>
              ) : null}
              <TableCell className="flex h-6 items-center gap-0.5">
                {m.hasPin ? <Badge>PIN</Badge> : null}
                {m.hasPassword ? <Badge>HQ login</Badge> : null}
              </TableCell>
              <TableCell>
                {!m.isActive ? (
                  <StatusPill>Inactive</StatusPill>
                ) : m.pinLockedUntil ? (
                  <StatusPill tone="warning">Locked</StatusPill>
                ) : (
                  <StatusPill tone="success">Active</StatusPill>
                )}
              </TableCell>
              <TableCell className="text-right">
                <Sheet>
                  <SheetTrigger asChild>
                    <Button variant="ghost" size="sm" aria-label={`Manage ${m.displayName}`}>
                      <Settings2 aria-hidden /> Manage
                    </Button>
                  </SheetTrigger>
                  <SheetContent
                    title={m.displayName}
                    description={`${m.roleName} · ${m.locationName ?? 'All locations'}`}
                  >
                    <ManageStaff member={m} roles={roles} />
                  </SheetContent>
                </Sheet>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
