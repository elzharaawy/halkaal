import { schema } from '@tably/db/pg';
import {
  cashFlowKindOf,
  dayBefore,
  journalRef,
  type CashFlowEntries,
  type CashFlowEntriesQuery,
  type CashFlowKind,
  type CashFlowQuery,
  type CashFlowReport,
  type ManualForm,
} from '@tably/domain';
import { cashFlowSections, cashHeld, cashLineOf, type CashAccount } from '@tably/ledger';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';
import { movements } from './statements';

const { accounts, locations } = schema;

const list = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
const num = (v: unknown) => Number(v ?? 0);
/** Sales and invoices put money on guests' accounts, refunds and credit notes take it off; the rest on 1050 is a guest paying. */
const BY_SALE = sql`coalesce(e.source_type in ('order', 'refund', 'invoice', 'credit_note'), false)`;

async function setup(tx: Tx, businessId: string, q: CashFlowQuery) {
  if (q.from > q.to) throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
  let locationName: string | null = null;
  if (q.locationId) {
    const [place] = await tx
      .select({ name: locations.name })
      .from(locations)
      .where(and(eq(locations.id, q.locationId), eq(locations.businessId, businessId)));
    if (!place) throw notFound('Location not found');
    locationName = place.name;
  }
  const chart: CashAccount[] = (
    await tx.select().from(accounts).where(eq(accounts.businessId, businessId))
  )
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((a) => ({ ...a, cashFlow: a.cashFlow as CashFlowKind | null }));
  const cash = chart.filter((a) => cashFlowKindOf(a) === 'cash');
  const counted = cash.filter((a) => !q.without.includes(a.id));
  if (counted.length === 0)
    throw new AppError(400, 'NO_CASH_ACCOUNTS', 'Leave at least one cash account in');
  return { locationName, chart, cash, counted };
}

/** The entries of the days that touch the cash accounts, each with what it did to them: `touched`. */
const touched = (businessId: string, q: CashFlowQuery, cashIds: readonly string[], where?: SQL) =>
  sql`touched as (
    select e.id, e.location_id, sum(l.debit_minor - l.credit_minor) as cash
    from journal_entries e join journal_lines l on l.entry_id = e.id
    where e.business_id = ${businessId} and e.entry_date between ${q.from} and ${q.to}
      and l.account_id in (${list(cashIds)}) ${where ?? sql``}
    group by e.id)`;
const atLocation = (q: CashFlowQuery) =>
  q.locationId ? sql`and e.location_id = ${q.locationId}` : undefined;

/** The cash flow statement of a span, for the whole business or one location's entries. */
export async function loadCashFlow(
  tx: Tx,
  businessId: string,
  q: CashFlowQuery,
): Promise<CashFlowReport> {
  const { locationName, chart, cash, counted } = await setup(tx, businessId, q);
  const ids = counted.map((a) => a.id);
  const heldOn = async (day: string) => {
    const rows = await movements(tx, businessId, {
      from: null,
      to: day,
      ...(q.locationId ? { locationId: q.locationId } : {}),
    });
    return cashHeld(counted, new Map(rows.map((r) => [r.accountId, r.debitMinor - r.creditMinor])));
  };
  const opening = await heldOn(dayBefore(q.from));
  const closing = await heldOn(q.to);
  const other = await tx.execute<{ account_id: string; by_sale: boolean; amount: string }>(sql`
    with ${touched(businessId, q, ids, atLocation(q))}
    select l.account_id, ${BY_SALE} as by_sale, sum(l.credit_minor - l.debit_minor) as amount
    from touched t join journal_entries e on e.id = t.id join journal_lines l on l.entry_id = t.id
    where l.account_id not in (${list(ids)})
    group by 1, 2`);
  const [flow] = (
    await tx.execute<{ in_minor: string; out_minor: string }>(sql`
      with ${touched(businessId, q, ids, atLocation(q))}
      select coalesce(sum(cash) filter (where cash > 0), 0) as in_minor,
        coalesce(-sum(cash) filter (where cash < 0), 0) as out_minor from touched`)
  ).rows;
  const [none] = (
    await tx.execute<{ entries: number; change: string }>(sql`
      with ${touched(businessId, q, ids, sql`and e.location_id is null`)}
      select count(*)::int as entries, coalesce(sum(cash), 0) as change from touched`)
  ).rows;
  const sections = cashFlowSections(
    chart,
    other.rows.map((r) => ({
      accountId: r.account_id,
      bySale: r.by_sale,
      amountMinor: num(r.amount),
    })),
  );
  const inMinor = num(flow?.in_minor);
  const outMinor = num(flow?.out_minor);
  const change = sections.reduce((n, s) => n + s.totalMinor, 0);
  return {
    businessId,
    from: q.from,
    to: q.to,
    locationId: q.locationId ?? null,
    locationName,
    accounts: cash.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      included: ids.includes(a.id),
    })),
    opening,
    closing,
    inMinor,
    outMinor,
    sections: sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l })) })),
    noVenue: { entries: num(none?.entries), changeMinor: num(none?.change) },
    matches:
      opening.totalMinor + change === closing.totalMinor &&
      opening.totalMinor + inMinor - outMinor === closing.totalMinor,
  };
}

/** The entries behind one line, newest first. */
export async function loadCashFlowEntries(
  tx: Tx,
  businessId: string,
  q: CashFlowEntriesQuery,
): Promise<CashFlowEntries> {
  const { chart, counted } = await setup(tx, businessId, q);
  const ids = counted.map((a) => a.id);
  const [accountId, part] = q.line.split(':');
  const account = chart.find((a) => a.id === accountId);
  if (!account || ids.includes(account.id)) throw notFound('There is no such line');
  const line = cashLineOf(account, part === 'charged');
  if (line.key !== q.line) throw notFound('There is no such line');
  const lines = sql`with ${touched(businessId, q, ids, atLocation(q))},
    line as (
      select t.id, t.cash, sum(l.credit_minor - l.debit_minor) as amount
      from touched t join journal_entries e on e.id = t.id join journal_lines l on l.entry_id = t.id
      where l.account_id = ${account.id} ${part ? sql`and ${BY_SALE} = ${part === 'charged'}` : sql``}
      group by t.id, t.cash)`;
  const [all] = (
    await tx.execute<{ n: number; total: string }>(
      sql`${lines} select count(*)::int as n, coalesce(sum(amount), 0) as total from line`,
    )
  ).rows;
  const { rows } = await tx.execute<{
    id: string;
    entry_no: number | null;
    entry_date: string;
    description: string;
    source_type: string | null;
    form: ManualForm | null;
    location_name: string | null;
    amount: string;
    cash: string;
  }>(sql`${lines}
    select e.id, e.entry_no, e.entry_date::text, e.description, e.source_type,
      (select r.form from manual_entry_requests r where r.entry_id = e.id and r.form is not null) as form,
      p.name as location_name, line.amount, line.cash
    from line join journal_entries e on e.id = line.id left join locations p on p.id = e.location_id
    order by e.entry_date desc, e.entry_no desc limit ${q.limit} offset ${q.offset}`);
  return {
    businessId,
    from: q.from,
    to: q.to,
    line,
    entries: rows.map((r) => ({
      id: r.id,
      ref: journalRef(num(r.entry_no)),
      entryDate: r.entry_date,
      description: r.description,
      sourceType: r.source_type,
      form: r.form,
      locationName: r.location_name,
      amountMinor: num(r.amount),
      cashMinor: num(r.cash),
    })),
    totalMinor: num(all?.total),
    total: num(all?.n),
    offset: q.offset,
    limit: q.limit,
  };
}
