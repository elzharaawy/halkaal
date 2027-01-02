import {
  cadenceLabel,
  clockLabel,
  reportCanBeSent,
  reportIsConsolidated,
  reportNeedsLocation,
  reportPermission,
  REPORT_FORMAT_LABEL,
  REPORT_FORMATS,
  REPORTS,
  SCHEDULE_COVERS,
  WEEKDAY_NAMES,
  type ReportKey,
  type ReportSchedule,
  type ReportSchedules,
  type ScheduleCadence,
} from '@tably/domain';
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
} from '@tably/ui';
import { Bell } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useFetcher } from 'react-router';
import { Field, FormError, useDialogState, usePermissions, type ActionResult } from './bits';
import { selectClass } from './po-form';

export interface ScheduleContext extends ReportSchedules {
  businessId: string;
  locations: { id: string; name: string }[];
}

const TIMES = Array.from({ length: 96 }, (_, i) => i * 15);
const reportOf = (key: ReportKey) => REPORTS.find((r) => r.key === key)!;

/** What Tably does about e-mail while no mail service is set up. */
export function EmailNotice() {
  return (
    <p role="status" className="rounded-md bg-warning-soft p-1 text-body-sm text-warning">
      Email isn’t set up yet, so no report is sent. You can save schedules now; they go out once
      your Tably administrator has connected a mail service.
    </p>
  );
}

export function ScheduleForm({
  data,
  schedule,
  start,
  fetcher,
}: {
  data: ScheduleContext;
  schedule: ReportSchedule | null;
  /** What a new one starts with: the report and location of the page it is made from. */
  start?: { report: ReportKey; locationId: string | null };
  fetcher: ReturnType<typeof useFetcher>;
}) {
  const perms = usePermissions();
  const reports = REPORTS.filter(
    (r) => reportCanBeSent(r.key) && perms.includes(reportPermission(r.key)),
  );
  const [reportKey, setReportKey] = useState<ReportKey>(
    schedule?.reportKey ?? start?.report ?? reports[0]?.key ?? 'sales-summary',
  );
  const [cadence, setCadence] = useState<ScheduleCadence>(schedule?.cadence ?? 'daily');
  const [covers, setCovers] = useState<string>(schedule?.covers ?? 'today');
  const result = fetcher.data as ActionResult | undefined;
  const chosen = new Set(schedule?.recipients.map((r) => r.membershipId) ?? []);
  const changeCadence = (next: ScheduleCadence) => {
    setCadence(next);
    // The span people usually want with it; still free to change.
    setCovers(next === 'daily' ? 'today' : next === 'weekly' ? 'last-7-days' : 'last-month');
  };
  return (
    <fetcher.Form method="post" action="/report-schedule" className="grid gap-2">
      {data.emailConfigured ? null : <EmailNotice />}
      <input type="hidden" name="intent" value="schedule" />
      <input type="hidden" name="businessId" value={data.businessId} />
      {schedule ? <input type="hidden" name="id" value={schedule.id} /> : null}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Report" htmlFor="sch-report">
          <select
            id="sch-report"
            name="reportKey"
            className={selectClass}
            value={reportKey}
            onChange={(e) => setReportKey(e.target.value as ReportKey)}
          >
            {reports.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Location" htmlFor="sch-location">
          <select
            id="sch-location"
            name="locationId"
            className={selectClass}
            defaultValue={schedule ? (schedule.locationId ?? '') : (start?.locationId ?? '')}
            disabled={reportIsConsolidated(reportKey)}
            required={reportNeedsLocation(reportKey)}
          >
            <option value="">
              {reportNeedsLocation(reportKey) ? 'Choose a location' : 'All locations'}
            </option>
            {data.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="How often" htmlFor="sch-cadence">
          <select
            id="sch-cadence"
            name="cadence"
            className={selectClass}
            value={cadence}
            onChange={(e) => changeCadence(e.target.value as ScheduleCadence)}
          >
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="monthly">Every month, on the 1st</option>
          </select>
        </Field>
        <Field label="At" htmlFor="sch-at">
          <select
            id="sch-at"
            name="minuteOfDay"
            className={selectClass}
            defaultValue={schedule?.minuteOfDay ?? 23 * 60 + 30}
          >
            {TIMES.map((t) => (
              <option key={t} value={t}>
                {clockLabel(t)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {cadence === 'weekly' ? (
        <Field label="On" htmlFor="sch-weekday">
          <select
            id="sch-weekday"
            name="weekday"
            className={selectClass}
            defaultValue={schedule?.weekday ?? 1}
          >
            {WEEKDAY_NAMES.map((d, i) => (
              <option key={d} value={i}>
                {d}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field
        label="Covering"
        htmlFor="sch-covers"
        hint={
          reportNeedsLocation(reportKey)
            ? 'Inventory reports cover the last 7 days, or the last 30 for a month.'
            : undefined
        }
      >
        <select
          id="sch-covers"
          name="covers"
          className={selectClass}
          value={covers}
          onChange={(e) => setCovers(e.target.value)}
        >
          {SCHEDULE_COVERS.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="File" htmlFor="sch-format">
        <select
          id="sch-format"
          name="format"
          className={selectClass}
          defaultValue={schedule?.format ?? 'csv'}
        >
          {REPORT_FORMATS.map((f) => (
            <option key={f} value={f}>
              {REPORT_FORMAT_LABEL[f]}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="grid gap-0.5">
        <legend className="pb-0.5 text-body-sm font-medium">Send to</legend>
        <div className="grid max-h-20 gap-0.5 overflow-auto rounded-md border p-1">
          {data.people.map((p) => (
            <label key={p.membershipId} className="flex items-center gap-1 text-body">
              <input
                type="checkbox"
                name="membershipId"
                value={p.membershipId}
                defaultChecked={chosen.has(p.membershipId) || data.people.length === 1}
              />
              <span className="flex-1">{p.name}</span>
              <span className="text-body-sm text-muted-foreground">{p.roleName}</span>
            </label>
          ))}
        </div>
        <p className="text-body-sm text-muted-foreground">
          Only people in your organisation. Each gets the report only if their role may see it.
        </p>
      </fieldset>
      <FormError message={result && !result.ok ? result.error : null} />
      <ModalFooter>
        {schedule ? (
          <Button
            type="submit"
            name="intent"
            value="unschedule"
            variant="ghost"
            className="mr-auto text-danger"
            formNoValidate
            disabled={fetcher.state !== 'idle'}
          >
            Stop sending
          </Button>
        ) : null}
        <ModalClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </ModalClose>
        <Button type="submit" disabled={fetcher.state !== 'idle'}>
          Save schedule
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}

export function ScheduleDialog({
  data,
  schedule = null,
  children,
}: {
  data: ScheduleContext;
  schedule?: ReportSchedule | null;
  children: ReactNode;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>{children}</ModalTrigger>
      <ModalContent
        title={schedule ? 'Change a schedule' : 'Schedule a report'}
        description="Sent by email as a file, with a link to the report in HQ."
      >
        <ScheduleForm data={data} schedule={schedule} fetcher={fetcher} />
      </ModalContent>
    </Modal>
  );
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/** The hub's Scheduled panel: what goes out, when and to how many; open one to change or stop it. */
export function ScheduledPanel({ data }: { data: ScheduleContext }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Scheduled</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1.5">
        {data.emailConfigured ? null : <EmailNotice />}
        {data.schedules.length === 0 ? (
          <p className="text-body text-muted-foreground">Nothing scheduled yet.</p>
        ) : null}
        <ul className="grid gap-1.5" aria-label="Scheduled reports">
          {data.schedules.map((s) => {
            const body = (
              <>
                <span className="grid size-4 shrink-0 place-items-center rounded-md border">
                  <Bell className="size-2" aria-hidden />
                </span>
                <span className="grid min-w-0 text-left">
                  <span className="font-semibold">
                    {reportOf(s.reportKey).name}
                    {s.locationName ? ` · ${s.locationName}` : ''}
                  </span>
                  <span className="text-body-sm text-muted-foreground">
                    {cadenceLabel(s)} · {REPORT_FORMAT_LABEL[s.format].split(' ')[0]} ·{' '}
                    {people(s.recipients.length)}
                  </span>
                  {s.lastProblem ? (
                    <span className="text-body-sm text-warning">{s.lastProblem}</span>
                  ) : null}
                </span>
              </>
            );
            return (
              <li key={s.id}>
                {s.canEdit ? (
                  <ScheduleDialog data={data} schedule={s}>
                    <button
                      type="button"
                      className="flex w-full items-start gap-1.5 rounded-md hover:bg-muted"
                    >
                      {body}
                    </button>
                  </ScheduleDialog>
                ) : (
                  <div className="flex items-start gap-1.5">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
        <p className="border-t pt-1.5 text-body-sm text-muted-foreground">
          Each person gets the reports their own role may see, as a file with a link to HQ.
        </p>
      </CardContent>
    </Card>
  );
}
