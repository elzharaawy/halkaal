import {
  hourlyLabel,
  OVERTIME_RULE_LABEL,
  OVERTIME_RULES,
  US_STATES,
  WEEKDAYS,
  type LabourSettings,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { parseMajor } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/location-labour';

export const meta: Route.MetaFunction = () => [{ title: 'Labour rules · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Settings · Locations',
  title: 'Labour rules',
  titleFrom: (d) => {
    const s = (d as { settings?: LabourSettings } | undefined)?.settings;
    return s ? `Labour rules: ${s.locationName}` : null;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  const settings = await apiOrThrow<LabourSettings>(
    context,
    `/locations/${params.locationId}/labour-settings`,
  );
  return { settings };
}

export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const base = `/locations/${params.locationId}`;
  if (text(form, 'intent') === 'minimum') {
    const minimumMinor = parseMajor(text(form, 'minimum'));
    const tipped = parseMajor(text(form, 'tipped') || text(form, 'minimum'));
    if (minimumMinor === null || tipped === null) return fail('Enter rates like 16.50');
    return send(context, `${base}/minimum-wages`, {
      validFrom: text(form, 'validFrom'),
      minimumMinor,
      tippedMinimumMinor: tipped,
    });
  }
  const auto = text(form, 'breakMode') === 'auto';
  // "28.5" % of sales, kept to tenths of a percent.
  const target = Number(text(form, 'labourTarget'));
  if (!Number.isFinite(target) || target < 1 || target > 100)
    return fail('Enter a labour target between 1 and 100 %');
  return send(
    context,
    `${base}/labour-settings`,
    {
      state: text(form, 'state') || null,
      workweekStart: Number(text(form, 'workweekStart')),
      overtimeRule: text(form, 'overtimeRule'),
      roundingMinutes: Number(text(form, 'roundingMinutes')),
      autoBreakMinutes: auto ? Number(text(form, 'breakMinutes')) : null,
      autoBreakAfterMinutes: auto ? Math.round(Number(text(form, 'breakAfterHours')) * 60) : null,
      labourTargetPpm: Math.round(target * 10) * 1_000,
    },
    'PUT',
  );
}

function Rules({ s, canEdit }: { s: LabourSettings; canEdit: boolean }) {
  const fetcher = useFetcher<typeof action>();
  const [breakMode, setBreakMode] = useState(s.autoBreakMinutes ? 'auto' : 'clocked');
  const saved = fetcher.data?.ok && fetcher.state === 'idle';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Where and when</CardTitle>
      </CardHeader>
      <CardContent>
        <fetcher.Form method="post" className="grid gap-2">
          <fieldset disabled={!canEdit} className="grid gap-2">
            <Field
              label="State"
              htmlFor="lab-state"
              hint="Decides which overtime and minimum wage rules apply."
            >
              <select
                id="lab-state"
                name="state"
                className={selectClass}
                defaultValue={s.state ?? ''}
              >
                <option value="">Not set</option>
                {Object.entries(US_STATES).map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Work week starts" htmlFor="lab-week">
                <select
                  id="lab-week"
                  name="workweekStart"
                  className={selectClass}
                  defaultValue={s.workweekStart}
                >
                  {WEEKDAYS.map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Overtime rule" htmlFor="lab-rule">
                <select
                  id="lab-rule"
                  name="overtimeRule"
                  className={selectClass}
                  defaultValue={s.overtimeRule}
                >
                  {OVERTIME_RULES.map((r) => (
                    <option key={r} value={r}>
                      {OVERTIME_RULE_LABEL[r]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field
              label="Rounding of clock times"
              htmlFor="lab-round"
              hint="Rounding must go both ways evenly; most places should leave it off."
            >
              <select
                id="lab-round"
                name="roundingMinutes"
                className={selectClass}
                defaultValue={s.roundingMinutes}
              >
                <option value={0}>None (exact minutes)</option>
                <option value={5}>Nearest 5 minutes</option>
                <option value={6}>Nearest 6 minutes</option>
                <option value={15}>Nearest 15 minutes</option>
              </select>
            </Field>
            <TextField
              id="lab-target"
              name="labourTarget"
              label="Labour cost target (% of sales)"
              type="number"
              min={1}
              max={100}
              step={0.1}
              defaultValue={s.labourTargetPpm / 10_000}
              hint="The rota shows labour cost against forecast sales with this target."
              required
            />
            <Field label="Unpaid break" htmlFor="lab-break">
              <select
                id="lab-break"
                name="breakMode"
                className={selectClass}
                value={breakMode}
                onChange={(e) => setBreakMode(e.target.value)}
              >
                <option value="clocked">Clocked by staff</option>
                <option value="auto">Automatic after a number of hours</option>
              </select>
            </Field>
            {breakMode === 'auto' ? (
              <div className="grid grid-cols-2 gap-2">
                <TextField
                  id="lab-break-minutes"
                  name="breakMinutes"
                  label="Break minutes"
                  type="number"
                  min={1}
                  max={120}
                  defaultValue={s.autoBreakMinutes ?? 30}
                  required
                />
                <TextField
                  id="lab-break-after"
                  name="breakAfterHours"
                  label="After a shift of (hours)"
                  type="number"
                  min={1}
                  max={16}
                  step={0.5}
                  defaultValue={s.autoBreakAfterMinutes ? s.autoBreakAfterMinutes / 60 : 6}
                  required
                />
              </div>
            ) : null}
          </fieldset>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          {canEdit ? (
            <div className="flex items-center justify-end gap-1">
              {saved ? (
                <span role="status" className="text-body text-success">
                  Saved.
                </span>
              ) : null}
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                Save
              </Button>
            </div>
          ) : null}
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

function MinimumWage({ s, canEdit }: { s: LabourSettings; canEdit: boolean }) {
  const fetcher = useFetcher<typeof action>();
  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b">
        <CardTitle>Minimum wage</CardTitle>
      </CardHeader>
      <Table aria-label="Minimum wages">
        <TableHeader>
          <TableRow>
            <TableHead>From</TableHead>
            <TableHead className="text-right">Minimum</TableHead>
            <TableHead className="text-right">Tipped minimum</TableHead>
            <TableHead>By</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {s.minimumWages.length === 0 ? (
            <TableRow>
              <TableCell colSpan={4} className="text-center text-muted-foreground">
                No minimum wage typed yet.
              </TableCell>
            </TableRow>
          ) : null}
          {s.minimumWages.map((w) => (
            <TableRow key={w.id}>
              <TableCell>
                {day(w.validFrom)}
                {s.currentMinimum?.id === w.id ? ' (now)' : ''}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {hourlyLabel(w.minimumMinor)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {hourlyLabel(w.tippedMinimumMinor)}
              </TableCell>
              <TableCell>{w.createdByName}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <CardContent className="grid gap-2 pt-2">
        {canEdit ? (
          <fetcher.Form method="post" className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-1">
            <input type="hidden" name="intent" value="minimum" />
            <TextField id="min-from" name="validFrom" label="From" type="date" required />
            <TextField id="min-rate" name="minimum" label="Minimum" inputMode="decimal" required />
            <TextField
              id="min-tipped"
              name="tipped"
              label="Tipped minimum"
              inputMode="decimal"
              placeholder="Same"
            />
            <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
              Add
            </Button>
          </fetcher.Form>
        ) : null}
        <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
        <p className="text-body-sm text-muted-foreground">
          Typed by you from your state&apos;s notice. Tably warns when a pay rate is below it; it
          does not decide what is lawful.
        </p>
      </CardContent>
    </Card>
  );
}

export default function LocationLabourPage({ loaderData }: Route.ComponentProps) {
  const { settings: s } = loaderData;
  const canEdit = usePermissions().includes('location:manage');
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Overtime, breaks and minimum wage at this location. Payroll taxes and the final pay are the payroll provider's."
        actions={
          // Payroll reads these rules without managing locations.
          canEdit ? (
            <Button asChild variant="outline">
              <Link to="/locations">
                <ArrowLeft aria-hidden /> Locations
              </Link>
            </Button>
          ) : undefined
        }
      />
      {[s.warning, s.payRuleWarning].filter(Boolean).map((w) => (
        <p
          key={w}
          role="status"
          className="flex items-start gap-1 rounded-md bg-warning-soft px-1.5 py-1 text-body"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-2 shrink-0 text-warning" />
          {w}
        </p>
      ))}
      <div className="grid items-start gap-2 lg:grid-cols-2">
        <Rules key={s.updatedByName ?? 'new'} s={s} canEdit={canEdit} />
        <MinimumWage s={s} canEdit={canEdit} />
      </div>
      {!s.saved ? (
        <p className="text-body text-muted-foreground">
          Not saved yet: these are the defaults (federal overtime, the week from Monday).
        </p>
      ) : null}
    </div>
  );
}
