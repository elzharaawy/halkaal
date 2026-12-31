import type { Location, Role, StaffMember } from '@tably/domain';
import {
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
} from '@tably/ui';
import { KeyRound, Plus, Unlock } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  TextField,
  useDialogState,
  useOwnAccess,
  type ActionResult,
} from './bits';
import { useClock } from './location-clock';

/** The choice "All locations" in the form (a select has no empty value). */
export const ALL_LOCATIONS = 'all';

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

function LocationSelect({
  id,
  value,
  onChange,
  locations,
  all,
  hint,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  locations: readonly Location[];
  all: boolean;
  hint?: string;
}) {
  return (
    <Field label="Location" htmlFor={id} hint={hint}>
      <Select name="locationId" value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {all ? <SelectItem value={ALL_LOCATIONS}>All locations</SelectItem> : null}
          {locations.map((l) => (
            <SelectItem key={l.id} value={l.id}>
              {l.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

export function AddStaffModal({
  locations,
  currentLocationId,
  roles,
}: {
  locations: Location[];
  roles: readonly Role[];
  currentLocationId: string | null;
}) {
  const fetcher = useFetcher<ActionResult>({ key: 'add-staff' });
  const [open, setOpen] = useDialogState(fetcher.data);
  const busy = fetcher.state !== 'idle';
  const { allLocations: all } = useOwnAccess();
  const start = currentLocationId ?? locations[0]?.id ?? '';
  const [where, setWhere] = useState(start);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (o) setWhere(start);
        setOpen(o);
      }}
    >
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
            <LocationSelect
              id="add-location"
              value={where}
              onChange={setWhere}
              locations={locations}
              all={all}
            />
          </div>
          {all ? (
            <p className="text-body text-muted-foreground">
              Finance and Payroll open only for people with all locations.
            </p>
          ) : null}
          <TextField
            id="add-pin"
            name="pin"
            label="Terminal PIN"
            hint={where === ALL_LOCATIONS ? 'A PIN works at one location only.' : '4 to 6 digits'}
            disabled={where === ALL_LOCATIONS}
            inputMode="numeric"
            pattern="\d{4,6}"
            autoComplete="off"
          />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="add-email"
              name="email"
              type="email"
              label={where === ALL_LOCATIONS ? 'HQ email' : 'HQ email (optional)'}
              required={where === ALL_LOCATIONS}
              autoComplete="off"
            />
            <TextField
              id="add-password"
              name="password"
              type="password"
              label="HQ password"
              required={where === ALL_LOCATIONS}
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

export function ManageStaff({
  member,
  roles,
  locations,
}: {
  member: StaffMember;
  roles: readonly Role[];
  locations: readonly Location[];
}) {
  const clock = useClock();
  const { membershipId: mine, allLocations: all } = useOwnAccess();
  const [where, setWhere] = useState(member.locationId ?? ALL_LOCATIONS);
  const details = useFetcher<ActionResult>();
  const pin = useFetcher<ActionResult>();
  const unlock = useFetcher<ActionResult>();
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
        {member.membershipId !== mine && (all || (member.locationId && locations.length > 1)) ? (
          <LocationSelect
            id={`l-${member.membershipId}`}
            value={where}
            onChange={setWhere}
            locations={locations}
            all={all}
            hint={
              where === ALL_LOCATIONS && member.hasPin
                ? 'Their terminal PIN stops working: a PIN works at one location only.'
                : undefined
            }
          />
        ) : null}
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
            Locked after too many wrong PINs until {clock.time(member.pinLockedUntil)}.
          </p>
          <Button type="submit" variant="outline" disabled={unlock.state !== 'idle'}>
            <Unlock aria-hidden /> Unlock PIN
          </Button>
        </unlock.Form>
      ) : null}
    </div>
  );
}
