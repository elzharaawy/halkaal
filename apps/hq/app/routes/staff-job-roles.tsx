import { hourlyLabel, JOB_ROLE_TONES, type JobRole } from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft, Pencil, Plus } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { staffBusiness } from '../lib/labour.server';
import { parseMajor, toMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff-job-roles';

export const meta: Route.MetaFunction = () => [{ title: 'Job roles · Tably HQ' }];
export const handle: PageHandle = { section: 'Staff', title: 'Job roles' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId } = await staffBusiness(request, context);
  const { jobRoles } = await apiOrThrow<{ jobRoles: JobRole[] }>(
    context,
    `/businesses/${businessId}/job-roles`,
  );
  return { businessId, jobRoles };
}

/** Static classes, so Tailwind keeps them. */
const DOT: Record<JobRole['tone'], string> = {
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  primary: 'bg-primary',
};

const TONE_LABEL: Record<JobRole['tone'], string> = {
  info: 'Blue',
  success: 'Green',
  warning: 'Amber',
  danger: 'Red',
  primary: 'Teal',
};

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const rate = parseMajor(text(form, 'rate') || '0');
  if (rate === null || rate < 0) return fail('Enter a rate like 12.50');
  const body = {
    name: text(form, 'name'),
    defaultRateMinor: rate,
    tipped: form.get('tipped') === 'on',
    tone: text(form, 'tone') || 'info',
  };
  if (text(form, 'intent') === 'archive')
    return send(
      context,
      `/job-roles/${text(form, 'id')}`,
      {
        isActive: text(form, 'active') === 'true',
      },
      'PATCH',
    );
  const id = text(form, 'id');
  return id
    ? send(context, `/job-roles/${id}`, body, 'PATCH')
    : send(context, `/businesses/${text(form, 'businessId')}/job-roles`, body);
}

function RoleDialog({ businessId, role }: { businessId: string; role?: JobRole }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const key = role?.id ?? 'new';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {role ? (
          <Button size="sm" variant="ghost" aria-label={`Edit ${role.name}`}>
            <Pencil aria-hidden /> Edit
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden /> Add job role
          </Button>
        )}
      </ModalTrigger>
      <ModalContent
        title={role ? `Edit ${role.name}` : 'Add job role'}
        description="The default rate is offered when you give someone this role; each person keeps their own rate."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="businessId" value={businessId} />
          {role ? <input type="hidden" name="id" value={role.id} /> : null}
          <TextField
            id={`role-name-${key}`}
            name="name"
            label="Name"
            defaultValue={role?.name}
            maxLength={60}
            required
          />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id={`role-rate-${key}`}
              name="rate"
              label="Default rate per hour"
              inputMode="decimal"
              defaultValue={role?.defaultRateMinor != null ? toMajor(role.defaultRateMinor) : ''}
              required
            />
            <Field label="Colour on the rota" htmlFor={`role-tone-${key}`}>
              <select
                id={`role-tone-${key}`}
                name="tone"
                className={selectClass}
                defaultValue={role?.tone ?? 'info'}
              >
                {JOB_ROLE_TONES.map((t) => (
                  <option key={t} value={t}>
                    {TONE_LABEL[t]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <label className="flex items-center gap-1 text-body">
            <input type="checkbox" name="tipped" defaultChecked={role?.tipped ?? false} />
            Tipped (earns tips; the tipped minimum wage applies)
          </label>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {role ? 'Save' : 'Add job role'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function Archive({ role }: { role: JobRole }) {
  const fetcher = useFetcher<typeof action>();
  return (
    <fetcher.Form method="post">
      <input type="hidden" name="intent" value="archive" />
      <input type="hidden" name="id" value={role.id} />
      <input type="hidden" name="active" value={String(!role.isActive)} />
      <Button type="submit" size="sm" variant="ghost" disabled={fetcher.state !== 'idle'}>
        {role.isActive ? 'Archive' : 'Restore'}
      </Button>
    </fetcher.Form>
  );
}

export default function JobRolesPage({ loaderData }: Route.ComponentProps) {
  const { businessId, jobRoles } = loaderData;
  const canPay = usePermissions().includes('payroll:run');
  return (
    <div className="grid gap-3">
      <PageHeader
        description="What people do on a shift. Rotas and clock-ins are by job role."
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/staff">
                <ArrowLeft aria-hidden /> Staff
              </Link>
            </Button>
            {canPay ? <RoleDialog businessId={businessId} /> : null}
          </>
        }
      />
      <Table aria-label="Job roles">
        <TableHeader>
          <TableRow>
            <TableHead>Job role</TableHead>
            {canPay ? <TableHead className="text-right">Default rate</TableHead> : null}
            <TableHead>Tipped</TableHead>
            <TableHead className="text-right">People</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobRoles.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-muted-foreground">
                No job roles yet.
              </TableCell>
            </TableRow>
          ) : null}
          {jobRoles.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium">
                <span className="flex items-center gap-1">
                  <span aria-hidden className={`size-1.5 rounded-full ${DOT[r.tone]}`} />
                  {r.name}
                </span>
              </TableCell>
              {canPay ? (
                <TableCell className="text-right tabular-nums">
                  {r.defaultRateMinor === null ? '–' : hourlyLabel(r.defaultRateMinor)}
                </TableCell>
              ) : null}
              <TableCell>{r.tipped ? <StatusPill tone="info">Tipped</StatusPill> : '–'}</TableCell>
              <TableCell className="text-right tabular-nums">{r.people}</TableCell>
              <TableCell>
                {r.isActive ? (
                  <StatusPill tone="success">Active</StatusPill>
                ) : (
                  <StatusPill>Archived</StatusPill>
                )}
              </TableCell>
              <TableCell className="text-right">
                {canPay ? (
                  <span className="flex justify-end gap-0.5">
                    <RoleDialog businessId={businessId} role={r} />
                    <Archive role={r} />
                  </span>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!canPay ? (
        <p className="text-body text-muted-foreground">
          Rates and changes to job roles are for owners and payroll admins.
        </p>
      ) : null}
    </div>
  );
}
