import {
  ACCOUNT_SECTIONS,
  ACCOUNT_TYPE_LABEL,
  ACCOUNT_TYPES,
  addDays,
  CASH_CODES,
  CASH_FLOW_LABEL,
  cashFlowChoices,
  cashFlowKindOf,
  defaultCashFlow,
  normalBalance,
  type AccountChanges,
  type AccountType,
  type CashFlowKind,
  type FinanceAccount,
  type GeneralLedger,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  cn,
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
import { Lock, Plus } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { FinanceBar } from '../components/finance-bar';
import { useClock } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { useQueryLink } from '../components/sales-report-bar';
import { api, apiOrThrow } from '../lib/api.server';
import { balance } from '../lib/finance';
import { financeQuery, loadChart } from '../lib/finance.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-accounts';

export const meta: Route.MetaFunction = () => [{ title: 'Chart of accounts · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Chart of accounts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const f = await financeQuery(request, context);
  const chart = await loadChart(context, f.businessId);
  const showArchived = f.query.get('archived') === '1';
  const selected = chart.accounts.find((a) => a.id === f.query.get('account')) ?? null;
  // The selected account's latest postings, from the last year of its general ledger.
  const recent = selected
    ? (
        await apiOrThrow<GeneralLedger>(
          context,
          `/businesses/${f.businessId}/general-ledger?${new URLSearchParams({
            accountId: selected.id,
            from: addDays(f.today, -365),
            to: f.today,
          }).toString()}`,
        )
      ).rows.slice(0, 5)
    : [];
  const changes = selected
    ? (await apiOrThrow<AccountChanges>(context, `/accounts/${selected.id}/changes`)).changes
    : [];
  return {
    businessId: f.businessId,
    changes,
    today: f.today,
    accounts: chart.accounts,
    showArchived,
    selected,
    recent,
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  const id = text(form, 'id');
  const result =
    intent === 'create'
      ? await api(context, `/businesses/${text(form, 'businessId')}/accounts`, {
          method: 'POST',
          body: {
            code: text(form, 'code'),
            name: text(form, 'name'),
            type: text(form, 'type'),
            reportGroup: text(form, 'reportGroup'),
          },
        })
      : intent === 'update'
        ? await api(context, `/accounts/${id}`, {
            method: 'PATCH',
            body: {
              ...(form.has('name') ? { name: text(form, 'name') } : {}),
              reportGroup: text(form, 'reportGroup'),
              ...(form.has('cashFlow') ? { cashFlow: text(form, 'cashFlow') || null } : {}),
            },
          })
        : intent === 'archive' || intent === 'restore'
          ? await api(context, `/accounts/${id}`, {
              method: 'PATCH',
              body: { isActive: intent === 'restore' },
            })
          : null;
  if (!result) return fail('Unknown action');
  return result.ok
    ? { ok: true, message: intent === 'update' ? 'Saved' : undefined }
    : fail(result.error?.message ?? 'Something went wrong');
}

function NewAccount({ businessId }: { businessId: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> New account
        </Button>
      </ModalTrigger>
      <ModalContent title="New account">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="create" />
          <input type="hidden" name="businessId" value={businessId} />
          <div className="grid grid-cols-[120px_1fr] gap-2">
            <TextField
              label="Code"
              id="account-code"
              name="code"
              inputMode="numeric"
              required
              autoComplete="off"
            />
            <TextField label="Name" id="account-name" name="name" required autoComplete="off" />
          </div>
          <Field
            label="Type"
            htmlFor="account-type"
            hint="Codes start with 1 for assets, 2 liabilities, 3 equity, 4 revenue, 5 to 7 expenses."
          >
            <select id="account-type" name="type" className={selectClass} defaultValue="expense">
              {ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ACCOUNT_TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </Field>
          <TextField
            label="Report group"
            id="account-group"
            name="reportGroup"
            hint="Optional: a heading for the profit & loss, like Occupancy or Marketing."
            autoComplete="off"
          />
          {fetcher.data && !fetcher.data.ok ? <FormError message={fetcher.data.error} /> : null}
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Add account
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function statusOf(a: FinanceAccount) {
  if (!a.isActive) return { label: 'Archived', tone: 'neutral' as const };
  if (a.isSystem) return { label: 'System', tone: 'info' as const };
  if (a.isBuiltIn) return { label: 'Built in', tone: 'neutral' as const };
  return null;
}

const CHANGED: Record<AccountChanges['changes'][number]['field'], string> = {
  name: 'Name',
  report_group: 'Report group',
  cash_flow: 'Cash flow',
  is_active: 'Status',
};

/** Who changed the account, and when. */
function Changes({
  account: a,
  changes,
}: {
  account: FinanceAccount;
  changes: AccountChanges['changes'];
}) {
  const clock = useClock();
  if (changes.length === 0) return null;
  const shown = (field: (typeof changes)[number]['field'], v: string | null) =>
    field === 'cash_flow'
      ? CASH_FLOW_LABEL[(v as CashFlowKind | null) ?? defaultCashFlow(a)]
      : field === 'is_active'
        ? v === 'true'
          ? 'Active'
          : 'Archived'
        : (v ?? 'none');
  return (
    <div className="grid gap-0.5 border-t pt-2 text-body">
      <h3 className="font-semibold">Changes</h3>
      <ul className="grid gap-0.5 text-muted-foreground">
        {changes.slice(0, 5).map((c) => (
          <li key={c.id}>
            {CHANGED[c.field]}: {shown(c.field, c.before)} → {shown(c.field, c.after)}
            <span className="block text-body-sm">
              {c.byName}, {clock.dateTime(c.at)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AccountPanel({
  account: a,
  recent,
  changes,
  canManage,
}: {
  account: FinanceAccount;
  changes: AccountChanges['changes'];
  recent: GeneralLedger['rows'];
  canManage: boolean;
}) {
  const save = useFetcher<typeof action>();
  const toggle = useFetcher<typeof action>();
  const status = statusOf(a);
  return (
    <Card>
      <CardContent className="grid gap-2 pt-2">
        <div className="flex items-start justify-between gap-1">
          <h2 className="text-title-sm font-semibold">
            <span className="tabular-nums">{a.code}</span> · {a.name}
          </h2>
          {status ? <StatusPill tone={status.tone}>{status.label}</StatusPill> : null}
        </div>
        <dl className="grid gap-0.5 text-body">
          {[
            ['Type', ACCOUNT_TYPE_LABEL[a.type]],
            ['Normal balance', normalBalance(a.type) === 'debit' ? 'Debit' : 'Credit'],
            ['Balance', balance(a.balanceMinor)],
            ['Report group', a.reportGroup ?? '–'],
            ['In the cash flow', CASH_FLOW_LABEL[cashFlowKindOf(a)]],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="grid gap-1 border-t pt-2">
          <div className="flex items-center justify-between">
            <h3 className="text-body font-semibold">Recent postings</h3>
            <Link
              to={`/finance/ledger?account=${a.id}`}
              className="text-body text-primary hover:underline"
            >
              General ledger
            </Link>
          </div>
          {recent.length === 0 ? (
            <p className="text-body text-muted-foreground">Nothing posted in the last year.</p>
          ) : (
            <ul className="grid gap-0.5 text-body">
              {recent.map((r, i) => (
                <li key={`${r.entryId}-${i}`} className="grid grid-cols-[56px_1fr_auto] gap-1">
                  <span className="text-muted-foreground">{day(r.entryDate)}</span>
                  <Link to={`/finance/journal/${r.entryId}`} className="truncate hover:underline">
                    {r.description}
                  </Link>
                  <span className="text-right tabular-nums">
                    {r.debitMinor ? formatMoney(r.debitMinor) : `−${formatMoney(r.creditMinor)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {a.isSystem ? (
          <p className="flex gap-1 rounded-md bg-info-soft px-1.5 py-1 text-body text-info">
            <Lock aria-hidden className="mt-0.5 size-2 shrink-0" />
            Only Tably&apos;s own postings change this account (sales, stock, tips, deposits and
            settlements), so it keeps reconciling. It cannot be renamed, archived or used in a
            manual entry.
          </p>
        ) : null}
        {canManage ? (
          <save.Form method="post" className="grid gap-1.5 border-t pt-2" key={a.id}>
            <input type="hidden" name="intent" value="update" />
            <input type="hidden" name="id" value={a.id} />
            {a.isSystem ? null : (
              <TextField label="Name" id="edit-name" name="name" defaultValue={a.name} required />
            )}
            <TextField
              label="Report group"
              id="edit-group"
              name="reportGroup"
              defaultValue={a.reportGroup ?? ''}
            />
            {a.isSystem || CASH_CODES.includes(a.code) ? null : (
              <Field
                label="In the cash flow"
                htmlFor="edit-cash-flow"
                hint="Changes past statements too, never the books."
              >
                <select
                  id="edit-cash-flow"
                  name="cashFlow"
                  className={selectClass}
                  defaultValue={a.cashFlow ?? ''}
                >
                  <option value="">As usual ({CASH_FLOW_LABEL[defaultCashFlow(a)]})</option>
                  {cashFlowChoices(a.type).map((k) => (
                    <option key={k} value={k}>
                      {CASH_FLOW_LABEL[k]}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {save.data && !save.data.ok ? <FormError message={save.data.error} /> : null}
            <div className="flex items-center gap-1">
              <Button type="submit" variant="outline" disabled={save.state !== 'idle'}>
                Save
              </Button>
              {save.data?.ok && save.state === 'idle' ? (
                <StatusPill tone="success">Saved</StatusPill>
              ) : null}
            </div>
          </save.Form>
        ) : null}
        {canManage && !a.isSystem && !(a.isBuiltIn && a.isActive) ? (
          <toggle.Form method="post" className="grid gap-1">
            <input type="hidden" name="intent" value={a.isActive ? 'archive' : 'restore'} />
            <input type="hidden" name="id" value={a.id} />
            {toggle.data && !toggle.data.ok ? <FormError message={toggle.data.error} /> : null}
            <Button
              type="submit"
              variant={a.isActive ? 'ghost' : 'outline'}
              disabled={toggle.state !== 'idle'}
            >
              {a.isActive ? 'Archive account' : 'Restore account'}
            </Button>
          </toggle.Form>
        ) : null}
        <Changes account={a} changes={changes} />
      </CardContent>
    </Card>
  );
}

export default function ChartOfAccountsPage({ loaderData }: Route.ComponentProps) {
  const { businessId, today, accounts, showArchived, selected, recent, changes } = loaderData;
  const canManage = usePermissions().includes('finance:manage');
  const link = useQueryLink();
  const archived = accounts.filter((a) => !a.isActive).length;
  const shown = accounts.filter((a) => showArchived || a.isActive);
  const sections = ACCOUNT_SECTIONS.map((s) => ({
    ...s,
    rows: shown.filter((a) => a.type === s.type),
    // Archived accounts have a zero balance, so the totals are the same either way.
    totalMinor: accounts
      .filter((a) => a.type === s.type)
      .reduce((sum, a) => sum + a.balanceMinor, 0),
  })).filter((s) => s.rows.length > 0);
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Chart of accounts"
        description={`Every location of the business · balances as of ${day(today)}`}
        actions={canManage ? <NewAccount businessId={businessId} /> : null}
      />
      {archived > 0 ? (
        <Link
          to={link({ archived: showArchived ? null : '1' })}
          className="justify-self-start text-body text-primary hover:underline"
        >
          {showArchived ? 'Hide archived accounts' : `Show archived accounts (${archived})`}
        </Link>
      ) : null}
      <div className="grid items-start gap-3 lg:grid-cols-[1fr_360px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Balance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sections.map((s) => (
                <SectionRows
                  key={s.type}
                  type={s.type}
                  label={s.label}
                  rows={s.rows}
                  totalMinor={s.totalMinor}
                  selectedId={selected?.id ?? null}
                  linkTo={(id) => link({ account: id })}
                />
              ))}
            </TableBody>
          </Table>
        </Card>
        {selected ? (
          <AccountPanel
            account={selected}
            recent={recent}
            changes={changes}
            canManage={canManage}
          />
        ) : (
          <Card>
            <CardContent className="pt-2 text-body text-muted-foreground">
              Choose an account to see its details and latest postings.
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function SectionRows({
  type,
  label,
  rows,
  totalMinor,
  selectedId,
  linkTo,
}: {
  type: AccountType;
  label: string;
  rows: FinanceAccount[];
  totalMinor: number;
  selectedId: string | null;
  linkTo: (id: string) => string;
}) {
  return (
    <>
      <TableRow className="bg-muted font-semibold" data-section={type}>
        <TableCell>{label}</TableCell>
        <TableCell />
        <TableCell className="text-right tabular-nums">{balance(totalMinor)}</TableCell>
      </TableRow>
      {rows.map((a) => {
        const status = statusOf(a);
        return (
          <TableRow
            key={a.id}
            className={cn(
              a.id === selectedId && 'bg-primary-soft',
              !a.isActive && 'text-muted-foreground',
            )}
          >
            <TableCell className="pl-4">
              <Link to={linkTo(a.id)} className="flex items-center gap-2 hover:underline">
                <span className="w-6 tabular-nums text-muted-foreground">{a.code}</span>
                <span>{a.name}</span>
                {status && !(a.isBuiltIn && a.isActive && !a.isSystem) ? (
                  <StatusPill tone={status.tone}>{status.label}</StatusPill>
                ) : null}
              </Link>
            </TableCell>
            <TableCell className="text-muted-foreground">
              {a.reportGroup ?? ACCOUNT_TYPE_LABEL[a.type]}
            </TableCell>
            <TableCell className="text-right tabular-nums">{balance(a.balanceMinor)}</TableCell>
          </TableRow>
        );
      })}
    </>
  );
}
