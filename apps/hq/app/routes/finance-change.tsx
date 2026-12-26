import type { CancelledEntry, JournalEntryDetail, ManualEntry } from '@tably/domain';
import { Button, Card, CardContent } from '@tably/ui';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Link, redirect, useFetcher } from 'react-router';
import { Field, PageHeader, fail, type ActionResult } from '../components/bits';
import { JournalForm, journalInputClass, type JournalBody } from '../components/journal-form';
import { api, apiOrThrow } from '../lib/api.server';
import { financeQuery, loadJournalChoices } from '../lib/finance.server';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-change';

export const meta: Route.MetaFunction = () => [{ title: 'Change entry · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Finance · Journal',
  title: 'Change entry',
  titleFrom: (d) => {
    const ref = (d as { entry?: { ref: string } } | undefined)?.entry?.ref;
    return ref ? `Change ${ref}` : null;
  },
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { entry, source, canChange } = await apiOrThrow<JournalEntryDetail>(
    context,
    `/journal-entries/${params.id}`,
  );
  // Changed or deleted meanwhile, or not theirs to change: the entry says so.
  if (!canChange || !source?.refId) throw redirect(`/finance/journal/${params.id}`);
  const [f, typed] = await Promise.all([
    financeQuery(request, context),
    apiOrThrow<ManualEntry>(context, `/manual-entries/${source.refId}`),
  ]);
  return {
    entry,
    typed,
    today: f.today,
    ...(await loadJournalChoices(context, { ...f, businessId: typed.businessId })),
  };
}

interface Payload {
  reason: string;
  reverseOn: string;
  entry: JournalBody;
}

export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  let body: Payload;
  try {
    body = JSON.parse(String(form.get('payload'))) as Payload;
  } catch {
    return fail('Something went wrong');
  }
  const done = await api<CancelledEntry>(context, `/journal-entries/${params.id}/change`, {
    method: 'POST',
    body,
  });
  if (!done.ok) return fail(done.error?.message ?? 'Could not change the entry');
  throw redirect(`/finance/journal/${done.data.correctedId}`);
}

/** Change a posted entry: why, and the entry as it should have been. The old one stays, cancelled by its opposite. */
export default function ChangeEntryPage({ loaderData }: Route.ComponentProps) {
  const { entry, typed, today, accounts, locations } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const [reason, setReason] = useState('');
  const [reverseOn, setReverseOn] = useState(entry.entryDate);
  const locked = typed.lockedThrough !== null && entry.entryDate <= typed.lockedThrough;
  return (
    <JournalForm
      start={typed}
      today={today}
      accounts={accounts}
      locations={locations}
      readyText="Ready to post once you say why."
      error={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null}
      header={({ body, ready }) => (
        <PageHeader
          description={`Posts the opposite of ${entry.ref} and the corrected entry below; ${entry.ref} stays on record`}
          actions={
            <>
              <Link
                to={`/finance/journal/${entry.id}`}
                className="mr-1 flex items-center gap-0.5 text-body text-primary hover:underline"
              >
                <ArrowLeft aria-hidden className="size-2" /> {entry.ref}
              </Link>
              <Button
                disabled={fetcher.state !== 'idle' || !ready || !reason.trim() || !reverseOn}
                onClick={() =>
                  void fetcher.submit(
                    {
                      payload: JSON.stringify({
                        reason: reason.trim(),
                        reverseOn,
                        entry: body,
                      } satisfies Payload),
                    },
                    { method: 'post' },
                  )
                }
              >
                Post the change
              </Button>
            </>
          }
        />
      )}
    >
      <Card>
        <CardContent className="grid items-start gap-2 pt-2 md:grid-cols-[1fr_260px]">
          <Field label="Why is it changed?" htmlFor="change-reason">
            <input
              id="change-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              required
              className={journalInputClass}
            />
          </Field>
          <Field
            label={`Date of the opposite of ${entry.ref}`}
            htmlFor="change-reverse-on"
            hint={
              locked
                ? `The books are locked up to ${day(typed.lockedThrough!)}: choose a later day here and below.`
                : 'The day of the entry, or later.'
            }
          >
            <input
              id="change-reverse-on"
              type="date"
              value={reverseOn}
              min={entry.entryDate}
              onChange={(e) => setReverseOn(e.target.value)}
              className={journalInputClass}
            />
          </Field>
        </CardContent>
      </Card>
    </JournalForm>
  );
}
