import {
  formatMinor,
  guessColumn,
  hoursLabel,
  journalRef,
  parseCsv,
  PAYROLL_RESULT_FIELDS,
  readPayrollResults,
  type PayRun,
  type PayrollMapping,
} from '@tably/domain';
import {
  Avatar,
  Button,
  cn,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Check, Circle, Download, Info, Send, Undo2, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  StaffTabs,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { periodRange, shortDay } from '../lib/payroll';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/payroll-run';

export const meta: Route.MetaFunction = () => [{ title: 'Pay run · Tably HQ' }];

export const handle: PageHandle = {
  section: 'Staff',
  title: 'Pay run',
  titleFrom: (data) => {
    const run = (data as { run?: PayRun } | undefined)?.run;
    return run ? `Pay run: ${periodRange(run.period)}` : null;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  return { run: await apiOrThrow<PayRun>(context, `/pay-periods/${params.periodId}/pay-run`) };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({
  params,
  request,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  let result;
  switch (text(form, 'intent')) {
    case 'send':
      result = await api(context, `/pay-periods/${params.periodId}/pay-run`, { method: 'POST' });
      break;
    case 'import': {
      let results: unknown;
      try {
        results = JSON.parse(text(form, 'results'));
      } catch {
        return fail('The file could not be read');
      }
      result = await api(context, `/pay-runs/${text(form, 'runId')}/results`, {
        method: 'POST',
        body: {
          results,
          taxesRemittedByProvider: form.get('remitted') === 'on',
          fileName: text(form, 'fileName') || null,
        },
      });
      break;
    }
    case 'post':
      result = await api(context, `/pay-runs/${text(form, 'runId')}/post`, { method: 'POST' });
      break;
    case 'reverse':
      result = await api(context, `/pay-runs/${text(form, 'runId')}/reverse`, {
        method: 'POST',
        body: { reason: text(form, 'reason'), entryDate: text(form, 'entryDate') || undefined },
      });
      break;
    default:
      return fail('Unknown action');
  }
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

/** The steps across the top (design: Timesheets approved — Sent to Gusto — Results imported — Posted). */
function Steps({ run }: { run: PayRun }) {
  const status = run.run?.status;
  const steps = [
    { label: 'Timesheets approved', done: run.period.status !== 'open' },
    { label: 'Sent to payroll', done: !!status },
    { label: 'Results imported', done: status === 'imported' || status === 'posted' },
    { label: 'Posted', done: status === 'posted' },
  ];
  return (
    <ol aria-label="Pay run steps" className="flex flex-wrap items-center gap-1.5">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-center gap-1.5">
          {i > 0 ? <span aria-hidden className="h-px w-3 bg-border" /> : null}
          <span
            className={cn(
              'flex items-center gap-0.5',
              s.done ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}
          >
            {s.done ? (
              <Check aria-hidden className="size-2 text-success" />
            ) : (
              <Circle aria-hidden className="size-2" />
            )}
            {s.label}
            <span className="sr-only">{s.done ? ' (done)' : ' (to do)'}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Import results: a file, then which of its columns holds what (the provider's layout is not fixed). */
function ImportResults({ run }: { run: PayRun }) {
  const fetcher = useFetcher<typeof action>({ key: 'import-results' });
  const [open, setOpen] = useDialogState(fetcher.data);
  const [file, setFile] = useState<{ name: string; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<PayrollMapping>({});
  const headers = file?.rows[0] ?? [];
  const people = run.people.map((p) => ({ membershipId: p.membershipId, name: p.name }));
  const read = file ? readPayrollResults(file.rows.slice(1), mapping, people) : null;
  const onFile = async (f: File | undefined) => {
    if (!f) return setFile(null);
    const rows = parseCsv(await f.text());
    const head = rows[0] ?? [];
    setFile({ name: f.name, rows });
    setMapping(
      Object.fromEntries(
        PAYROLL_RESULT_FIELDS.map((field) => [field.key, guessColumn(head, field.key)]).filter(
          ([, col]) => (col as number) >= 0,
        ),
      ),
    );
  };
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <Upload aria-hidden /> Import results
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Import payroll results"
        description="The provider's results file (CSV). Match its columns, check the people found, then import."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="import" />
          <input type="hidden" name="runId" value={run.run?.id ?? ''} />
          <input type="hidden" name="fileName" value={file?.name ?? ''} />
          <input type="hidden" name="results" value={JSON.stringify(read?.results ?? [])} />
          <Field label="Results file" htmlFor="results-file">
            <input
              id="results-file"
              type="file"
              accept=".csv,text/csv"
              className="text-sm"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </Field>
          {file ? (
            <div className="grid grid-cols-2 gap-1.5">
              {PAYROLL_RESULT_FIELDS.map((field) => (
                <Field key={field.key} label={field.label} htmlFor={`col-${field.key}`}>
                  <select
                    id={`col-${field.key}`}
                    className="h-4.5 rounded-md border bg-surface px-1 text-sm"
                    value={mapping[field.key] ?? ''}
                    onChange={(e) =>
                      setMapping((m) => {
                        const next = { ...m };
                        if (e.target.value === '') delete next[field.key];
                        else next[field.key] = Number(e.target.value);
                        return next;
                      })
                    }
                  >
                    <option value="">
                      {field.required ? 'Choose a column' : 'Not in the file (0)'}
                    </option>
                    {headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
          ) : null}
          <label className="flex items-center gap-1 text-sm">
            <input type="checkbox" name="remitted" defaultChecked /> The provider pays the taxes
            over (Gusto does)
          </label>
          {read ? (
            <p role="status" className="text-body-sm text-muted-foreground">
              {read.results.length} {read.results.length === 1 ? 'person' : 'people'} found.
            </p>
          ) : null}
          {read?.problems.length ? (
            <ul className="grid gap-0.5 rounded-md bg-warning-soft px-1.5 py-1 text-sm text-warning">
              {read.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </ModalClose>
            <Button
              type="submit"
              disabled={
                !read ||
                read.results.length === 0 ||
                read.problems.length > 0 ||
                fetcher.state !== 'idle'
              }
            >
              Import
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Reverse a posted run: opposite entries, tips owed again and the timesheets open for the corrected run. */
function ReverseRun({ run }: { run: PayRun }) {
  const fetcher = useFetcher<typeof action>({ key: 'reverse-run' });
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <Undo2 aria-hidden /> Reverse pay run
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Reverse this pay run"
        description="Posts the opposite of each of its entries on the day you choose; the originals stay on record. The card tips it paid are owed again and the timesheets open, so you can correct them and make a new run."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="reverse" />
          <input type="hidden" name="runId" value={run.run!.id} />
          <TextField
            id="reverse-date"
            name="entryDate"
            label="Reversal date"
            type="date"
            min={run.period.payDate}
            defaultValue={run.period.payDate}
            required
          />
          <TextField id="reverse-reason" name="reason" label="Reason" maxLength={200} required />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Reverse
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** Runs of this period that were reversed: who, when, why, and their entries with the reversals. */
function ReversedRuns({ run }: { run: PayRun }) {
  if (run.reversedRuns.length === 0) return null;
  return (
    <section aria-label="Reversed pay runs" className="grid gap-1">
      <h2 className="text-title-sm font-semibold">Reversed pay runs</h2>
      {run.reversedRuns.map((r) => (
        <div key={r.id} className="rounded-lg border border-border bg-surface px-2 py-1.5 text-sm">
          <p>
            Posted by {r.postedByName ?? 'someone'}, reversed on {shortDay(r.reversalDate)} by{' '}
            {r.reversedByName}: <span className="font-medium">{r.reason}</span>
          </p>
          <p className="text-muted-foreground">
            {r.entries.map((e, i) => (
              <span key={e.entryId}>
                {i > 0 ? ' · ' : ''}
                <Link to={`/finance/journal/${e.entryId}`} className="underline">
                  {e.entryNo ? journalRef(e.entryNo) : 'the entry'}
                </Link>
                {e.reversalEntryId ? (
                  <>
                    {' reversed by '}
                    <Link to={`/finance/journal/${e.reversalEntryId}`} className="underline">
                      {e.reversalEntryNo ? journalRef(e.reversalEntryNo) : 'its reversal'}
                    </Link>
                  </>
                ) : null}
              </span>
            ))}
          </p>
        </div>
      ))}
    </section>
  );
}

export default function PayRunPage({ loaderData }: Route.ComponentProps) {
  const { run } = loaderData;
  const send = useFetcher<typeof action>({ key: 'send-run' });
  const postRun = useFetcher<typeof action>({ key: 'post-run' });
  const status = run.run?.status;
  const r = run.totals.result;
  const csv = run.exports.find((e) => e.key === 'csv');
  const gusto = run.exports.find((e) => e.key === 'gusto');
  const canExport = run.period.status !== 'open';
  return (
    <>
      <PageHeader
        description={`Pay date ${shortDay(run.period.payDate)}.`}
        actions={
          <>
            {csv && canExport ? (
              <Button asChild variant="outline">
                <a href={`/payroll/${run.period.id}/export?format=csv`} download>
                  <Download aria-hidden /> Download CSV
                </a>
              </Button>
            ) : null}
            {gusto ? (
              <Button
                variant="outline"
                disabled
                title="Waiting for Gusto's template: use the plain CSV for now"
              >
                <Download aria-hidden /> {gusto.label} · needs template
              </Button>
            ) : null}
            {!run.run && canExport ? (
              <send.Form method="post">
                <input type="hidden" name="intent" value="send" />
                <Button type="submit" disabled={send.state !== 'idle'}>
                  <Send aria-hidden /> Mark as sent
                </Button>
              </send.Form>
            ) : null}
            {status === 'exported' || status === 'imported' ? <ImportResults run={run} /> : null}
            {status === 'imported' ? (
              <postRun.Form method="post">
                <input type="hidden" name="intent" value="post" />
                <input type="hidden" name="runId" value={run.run!.id} />
                <Button type="submit" disabled={postRun.state !== 'idle'}>
                  <Check aria-hidden /> Post to the books
                </Button>
              </postRun.Form>
            ) : null}
            {status === 'posted' && run.reversal.allowed && !run.reversal.blocker ? (
              <ReverseRun run={run} />
            ) : null}
          </>
        }
      />
      <StaffTabs />
      <Steps run={run} />
      <FormError message={send.data && !send.data.ok ? send.data.error : null} />
      <FormError message={postRun.data && !postRun.data.ok ? postRun.data.error : null} />
      {status === 'posted' && run.reversal.allowed && run.reversal.blocker ? (
        <p role="note" className="rounded-md bg-warning-soft px-1.5 py-1 text-sm text-warning">
          {run.reversal.blocker}
        </p>
      ) : null}
      {run.blockers.map((b) => (
        <p
          key={b}
          role="note"
          className="rounded-md bg-warning-soft px-1.5 py-1 text-sm text-warning"
        >
          {b}{' '}
          <Link to={`/timesheets?period=${run.period.id}`} className="underline">
            Open timesheets
          </Link>
        </p>
      ))}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Gross pay"
          value={formatMinor(r ? r.grossMinor : run.totals.grossEstimateMinor)}
          detail={
            r
              ? `Payroll provider · Tably estimated ${formatMinor(run.totals.grossEstimateMinor)}`
              : 'Tably estimate, before the provider’s results'
          }
        />
        <StatTile
          label="Employer taxes"
          value={r ? formatMinor(r.employerTaxesMinor) : '—'}
          detail="Social Security, Medicare, FUTA, SUTA"
        />
        <StatTile
          label="Card tips paid"
          value={formatMinor(r ? r.tipsMinor : run.totals.cardTipsMinor)}
          detail="Closes 2200 Tips payable"
        />
        <StatTile
          label="From the bank"
          value={run.totals.bankMinor === null ? '—' : formatMinor(run.totals.bankMinor)}
          detail={`Pay date ${shortDay(run.period.payDate)} · 1100`}
        />
      </div>
      <Table aria-label="Pay run">
        <TableHeader>
          <TableRow>
            <TableHead>Staff</TableHead>
            <TableHead className="text-right">Hours</TableHead>
            <TableHead className="text-right">Overtime</TableHead>
            <TableHead className="text-right">Leave</TableHead>
            <TableHead className="text-right">Tably estimate</TableHead>
            <TableHead className="text-right">Provider gross</TableHead>
            <TableHead className="text-right">Tips</TableHead>
            <TableHead className="text-right">Net pay</TableHead>
            <TableHead>
              <span className="sr-only">Check</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {run.people.length === 0 ? (
            <TableRow>
              <TableCell colSpan={9} className="text-center text-muted-foreground">
                {run.period.status === 'open'
                  ? 'Approve the timesheets and lock the period to see what goes to payroll.'
                  : 'Nobody worked, took leave or earned tips in this period.'}
              </TableCell>
            </TableRow>
          ) : null}
          {run.people.map((p) => (
            <TableRow key={p.membershipId}>
              <TableCell>
                <span className="flex items-center gap-1 font-medium">
                  <Avatar name={p.name} size="sm" />
                  {p.name}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {hoursLabel(p.regularSeconds + p.overtimeSeconds)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {hoursLabel(p.overtimeSeconds)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {hoursLabel(p.leaveSeconds)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {p.grossEstimateMinor === null ? (
                  <span className="text-muted-foreground">No rate</span>
                ) : (
                  formatMinor(p.grossEstimateMinor)
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {p.result ? formatMinor(p.result.grossMinor) : '—'}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMinor(p.result ? p.result.tipsMinor : p.cardTipsMinor)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {p.result ? formatMinor(p.result.netMinor) : '—'}
              </TableCell>
              <TableCell>
                {p.result === null ? null : p.differenceMinor === 0 ? (
                  <Check aria-label="Matches Tably's estimate" className="size-2 text-success" />
                ) : p.differenceMinor === null ? (
                  <span className="text-body-sm text-muted-foreground">No estimate</span>
                ) : (
                  <span className="flex items-center gap-0.5 text-body-sm">
                    <AlertTriangle aria-hidden className="size-2 text-warning" />
                    {formatMinor(Math.abs(p.differenceMinor))} apart
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {run.postings.length ? (
        <div
          role="note"
          className="flex gap-1 rounded-lg bg-info-soft px-2 py-1.5 text-sm text-info"
        >
          <Info aria-hidden className="mt-0.5 size-2 shrink-0" />
          <div className="grid gap-0.5">
            {run.postings.map((p) => (
              <p key={p.locationId}>
                {status === 'posted' ? 'Posted' : 'Posts'} on {shortDay(run.period.payDate)} for{' '}
                {p.locationName}: Wages +{formatMinor(p.amounts.grossMinor)} · Employer payroll
                taxes +{formatMinor(p.amounts.employerTaxesMinor)}
                {p.amounts.employerBenefitsMinor
                  ? ` · Benefits +${formatMinor(p.amounts.employerBenefitsMinor)}`
                  : ''}{' '}
                · Tips payable −{formatMinor(p.amounts.tipsMinor)} · Bank −
                {formatMinor(p.bankMinor)}
                {p.entryId ? (
                  <>
                    {' '}
                    ·{' '}
                    <Link to={`/finance/journal/${p.entryId}`} className="underline">
                      the entry
                    </Link>
                  </>
                ) : null}
              </p>
            ))}
            <p>
              The provider&apos;s numbers are the ones posted; a difference from Tably&apos;s
              estimate is shown, not changed.
            </p>
          </div>
        </div>
      ) : null}
      <ReversedRuns run={run} />
    </>
  );
}
