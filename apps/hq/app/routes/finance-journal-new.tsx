import { type ManualEntry } from '@tably/domain';
import { Button } from '@tably/ui';
import { redirect, useFetcher } from 'react-router';
import { PageHeader, fail, type ActionResult } from '../components/bits';
import { JournalForm, type JournalBody } from '../components/journal-form';
import { api, apiOrThrow } from '../lib/api.server';
import { financeQuery, loadJournalChoices } from '../lib/finance.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-journal-new';

export const meta: Route.MetaFunction = () => [{ title: 'New journal · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Finance · Journal',
  title: 'New journal',
  titleFrom: (d) =>
    (d as { draft?: ManualEntry | null } | undefined)?.draft ? 'Edit draft journal' : null,
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const f = await financeQuery(request, context);
  const draftId = f.query.get('draft');
  const draft = draftId
    ? await apiOrThrow<ManualEntry>(context, `/manual-entries/${draftId}`)
    : null;
  if (draft && (draft.status !== 'draft' || !draft.canEdit))
    throw redirect(`/finance/manual/${draft.id}`);
  return {
    businessId: f.businessId,
    today: f.today,
    ...(await loadJournalChoices(context, f)),
    draft,
  };
}

interface Payload {
  businessId: string;
  draftId: string | null;
  body: Record<string, unknown>;
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  let payload: Payload;
  try {
    payload = JSON.parse(String(form.get('payload'))) as Payload;
  } catch {
    return fail('Something went wrong');
  }
  const result = payload.draftId
    ? await api<ManualEntry>(context, `/manual-entries/${payload.draftId}`, {
        method: 'PUT',
        body: payload.body,
      })
    : await api<ManualEntry>(context, `/businesses/${payload.businessId}/manual-entries`, {
        method: 'POST',
        body: payload.body,
      });
  if (!result.ok) return fail(result.error?.message ?? 'Something went wrong');
  const saved = result.data;
  throw redirect(
    saved.status === 'posted' && saved.entry
      ? `/finance/journal/${saved.entry.id}`
      : `/finance/manual/${saved.id}`,
  );
}

export default function NewJournalPage({ loaderData }: Route.ComponentProps) {
  const { businessId, today, accounts, locations, draft } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';
  const send = (body: JournalBody, submit: boolean) =>
    fetcher.submit(
      {
        payload: JSON.stringify({
          businessId,
          draftId: draft?.id ?? null,
          body: { ...body, submit },
        } satisfies Payload),
      },
      { method: 'post' },
    );
  return (
    <JournalForm
      start={draft}
      today={today}
      accounts={accounts}
      locations={locations}
      error={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null}
      header={({ body, ready, empty }) => (
        <PageHeader
          description="Manual journal · posts to the ledger; changing or deleting it later posts the opposite entry"
          actions={
            <>
              <Button variant="outline" disabled={busy || empty} onClick={() => send(body, false)}>
                Save draft
              </Button>
              <Button disabled={busy || !ready} onClick={() => send(body, true)}>
                Post journal
              </Button>
            </>
          }
        />
      )}
    />
  );
}
