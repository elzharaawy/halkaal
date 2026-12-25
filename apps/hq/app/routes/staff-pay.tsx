import { hourlyLabel, type JobRole, type StaffPay } from '@tably/domain';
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
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, ArrowLeft, Info, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { staffBusiness } from '../lib/labour.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff-pay';

export const meta: Route.MetaFunction = () => [{ title: 'Job roles & pay · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Staff',
  title: 'Job roles & pay',
  titleFrom: (d) => (d as { pay?: StaffPay } | undefined)?.pay?.name ?? null,
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { businessId, venues } = await staffBusiness(request, context);
  const base = `/businesses/${businessId}`;
  const [pay, { jobRoles }] = await Promise.all([
    apiOrThrow<StaffPay>(context, `${base}/staff/${params.membershipId}/pay`),
    apiOrThrow<{ jobRoles: JobRole[] }>(context, `${base}/job-roles`),
  ]);
  // The API's day (the location's trading day), so a rate starting "today" is the one shown as current.
  return { pay, jobRoles, venues, today: pay.today };
}

export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const base = `/businesses/${text(form, 'businessId')}/staff/${params.membershipId}`;
  if (text(form, 'intent') === 'rate') {
    const rateMinor = parseMajor(text(form, 'rate') || '0');
    if (rateMinor === null || rateMinor < 0) return fail('Enter a rate like 12.50');
    return send(context, `${base}/rates`, {
      jobRoleId: text(form, 'jobRoleId'),
      rateMinor,
      validFrom: text(form, 'validFrom'),
      active: text(form, 'active') !== 'false',
    });
  }
  const salaried = text(form, 'employmentType') === 'salaried';
  const salary = salaried && text(form, 'salary') ? parseMajor(text(form, 'salary')) : null;
  if (salaried && text(form, 'salary') && salary === null) return fail('Enter a salary like 58000');
  return send(
    context,
    `${base}/profile`,
    {
      employmentType: salaried ? 'salaried' : 'hourly',
      exempt: salaried && form.get('exempt') === 'on',
      salaryMinor: salary,
      homeLocationId: text(form, 'homeLocationId') || null,
      defaultJobRoleId: text(form, 'defaultJobRoleId') || null,
      startedOn: text(form, 'startedOn') || null,
      endedOn: text(form, 'endedOn') || null,
      payrollId: text(form, 'payrollId') || null,
    },
    'PUT',
  );
}

function RateDialog({
  pay,
  jobRoles,
  today,
  current,
}: {
  pay: StaffPay;
  jobRoles: JobRole[];
  today: string;
  current?: StaffPay['current'][number];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const usable = jobRoles.filter((r) => r.isActive);
  const [roleId, setRoleId] = useState(current?.jobRoleId ?? usable[0]?.id ?? '');
  const role = jobRoles.find((r) => r.id === roleId);
  const [rate, setRate] = useState(
    current
      ? toMajor(current.rateMinor)
      : role?.defaultRateMinor != null
        ? toMajor(role.defaultRateMinor)
        : '',
  );
  const key = current?.jobRoleId ?? 'new';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {current ? (
          <Button size="sm" variant="ghost" aria-label={`Change rate for ${current.jobRoleName}`}>
            Change rate
          </Button>
        ) : (
          <Button variant="outline" disabled={usable.length === 0}>
            <Plus aria-hidden /> Add job role
          </Button>
        )}
      </ModalTrigger>
      <ModalContent
        title={current ? `${current.jobRoleName}: new rate` : `Add a job role for ${pay.name}`}
        description="The rate applies from the day you choose. Shifts before it keep the old rate."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="rate" />
          <input type="hidden" name="businessId" value={pay.businessId} />
          {current ? (
            <input type="hidden" name="jobRoleId" value={current.jobRoleId} />
          ) : (
            <Field label="Job role" htmlFor={`rate-role-${key}`}>
              <select
                id={`rate-role-${key}`}
                name="jobRoleId"
                className={selectClass}
                value={roleId}
                onChange={(e) => {
                  setRoleId(e.target.value);
                  const r = jobRoles.find((x) => x.id === e.target.value);
                  if (r?.defaultRateMinor != null) setRate(toMajor(r.defaultRateMinor));
                }}
              >
                {usable.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id={`rate-amount-${key}`}
              name="rate"
              label="Rate per hour"
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              required
            />
            <TextField
              id={`rate-from-${key}`}
              name="validFrom"
              label="From"
              type="date"
              defaultValue={today}
              required
            />
          </div>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            {current ? (
              <Button
                type="submit"
                name="active"
                value="false"
                variant="ghost"
                className="mr-auto text-danger"
                disabled={fetcher.state !== 'idle'}
              >
                Take this role away
              </Button>
            ) : null}
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Save rate
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function Employment({
  pay,
  jobRoles,
  venues,
}: {
  pay: StaffPay;
  jobRoles: JobRole[];
  venues: { id: string; name: string }[];
}) {
  const fetcher = useFetcher<typeof action>();
  const p = pay.profile;
  const [type, setType] = useState(p.employmentType);
  const saved = fetcher.data?.ok && fetcher.state === 'idle';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Employment</CardTitle>
      </CardHeader>
      <CardContent>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="profile" />
          <input type="hidden" name="businessId" value={pay.businessId} />
          <Field label="Type" htmlFor="emp-type">
            <select
              id="emp-type"
              name="employmentType"
              className={selectClass}
              value={type}
              onChange={(e) => setType(e.target.value as typeof type)}
            >
              <option value="hourly">Hourly</option>
              <option value="salaried">Salaried</option>
            </select>
          </Field>
          {type === 'salaried' ? (
            <div className="grid grid-cols-2 items-end gap-2">
              <TextField
                id="emp-salary"
                name="salary"
                label="Yearly salary"
                inputMode="decimal"
                defaultValue={p.salaryMinor != null ? toMajor(p.salaryMinor) : ''}
              />
              <label className="flex h-4.5 items-center gap-1 text-body">
                <input type="checkbox" name="exempt" defaultChecked={p.exempt} />
                Exempt from overtime
              </label>
            </div>
          ) : null}
          <Field label="Works at" htmlFor="emp-home">
            <select
              id="emp-home"
              name="homeLocationId"
              className={selectClass}
              defaultValue={p.homeLocationId ?? ''}
            >
              <option value="">Not set</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Default job role" htmlFor="emp-role">
            <select
              id="emp-role"
              name="defaultJobRoleId"
              className={selectClass}
              defaultValue={p.defaultJobRoleId ?? ''}
            >
              <option value="">None</option>
              {jobRoles
                .filter((r) => pay.current.some((c) => c.jobRoleId === r.id))
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="emp-start"
              name="startedOn"
              label="Started"
              type="date"
              defaultValue={p.startedOn ?? ''}
            />
            <TextField
              id="emp-end"
              name="endedOn"
              label="Leaving on"
              type="date"
              defaultValue={p.endedOn ?? ''}
            />
          </div>
          <TextField
            id="emp-payroll"
            name="payrollId"
            label="Payroll id"
            hint="The employee id at Gusto, so hours reach the right person. Never a Social Security number."
            defaultValue={p.payrollId ?? ''}
            maxLength={40}
          />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <div className="flex items-center justify-end gap-1">
            {saved ? (
              <span role="status" className="text-body text-success">
                Saved.
              </span>
            ) : null}
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Save changes
            </Button>
          </div>
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

export default function StaffPayPage({ loaderData }: Route.ComponentProps) {
  const { pay, jobRoles, venues, today } = loaderData;
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`${pay.roleName} · job roles and pay. Tax forms, Social Security numbers and bank details stay with the payroll provider.`}
        actions={
          <Button asChild variant="outline">
            <Link to="/staff">
              <ArrowLeft aria-hidden /> Staff
            </Link>
          </Button>
        }
      />
      {pay.warnings.map((w) => (
        <p
          key={w}
          role="status"
          className="flex items-start gap-1 rounded-md bg-warning-soft px-1.5 py-1 text-body"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-2 shrink-0 text-warning" />
          {w}
        </p>
      ))}
      <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid gap-2">
          <Card className="overflow-hidden">
            <CardHeader className="flex-row items-center justify-between border-b">
              <CardTitle>Job roles and pay rates</CardTitle>
              <RateDialog pay={pay} jobRoles={jobRoles} today={today} />
            </CardHeader>
            <Table aria-label="Job roles and pay rates">
              <TableHeader>
                <TableRow>
                  <TableHead>Job role</TableHead>
                  <TableHead className="text-right">Rate</TableHead>
                  <TableHead>Since</TableHead>
                  <TableHead>Tipped</TableHead>
                  <TableHead>Default</TableHead>
                  <TableHead>
                    <span className="sr-only">Change</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pay.current.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground">
                      No job role yet.
                    </TableCell>
                  </TableRow>
                ) : null}
                {pay.current.map((c) => (
                  <TableRow key={c.jobRoleId}>
                    <TableCell className="font-medium">{c.jobRoleName}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {hourlyLabel(c.rateMinor)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{day(c.since)}</TableCell>
                    <TableCell>
                      {c.tipped ? <StatusPill tone="info">Tipped</StatusPill> : null}
                    </TableCell>
                    <TableCell>
                      {c.isDefault ? <StatusPill tone="success">Default</StatusPill> : null}
                    </TableCell>
                    <TableCell className="text-right">
                      <RateDialog pay={pay} jobRoles={jobRoles} today={today} current={c} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          <Card className="overflow-hidden">
            <CardHeader className="border-b">
              <CardTitle>Rate history</CardTitle>
            </CardHeader>
            <Table aria-label="Rate history">
              <TableHeader>
                <TableRow>
                  <TableHead>Job role</TableHead>
                  <TableHead className="text-right">Rate</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>Changed by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pay.history.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground">
                      No changes yet.
                    </TableCell>
                  </TableRow>
                ) : null}
                {pay.history.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>{h.jobRoleName}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {h.active ? hourlyLabel(h.rateMinor) : 'Taken away'}
                    </TableCell>
                    <TableCell>{day(h.validFrom)}</TableCell>
                    <TableCell>{h.validTo ? day(h.validTo) : '–'}</TableCell>
                    <TableCell>{h.createdByName}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </div>
        <div className="grid gap-2">
          <Employment pay={pay} jobRoles={jobRoles} venues={venues} />
          <p className="flex items-start gap-1 rounded-md bg-info-soft px-1.5 py-1 text-body">
            <Info aria-hidden className="mt-0.5 size-2 shrink-0 text-info" />
            {pay.profile.employmentType === 'salaried' && pay.profile.salaryMinor
              ? `${formatMoney(pay.profile.salaryMinor)} a year. Salaried pay comes from the payroll provider unchanged.`
              : 'Tably estimates gross pay from hours and these rates; the payroll provider calculates what is paid.'}
          </p>
        </div>
      </div>
    </div>
  );
}
