import { schema } from '@tably/db/pg';
import {
  dueLosses,
  formatMinor,
  heldOn,
  isDrawerExpenseAccount,
  lossDay,
  maybeBookedRange,
  monthDays,
  monthLabel,
  monthLoss,
  type AssetAccountPurpose,
  type AssetEvent,
  type AssetLine,
  type AssetPlan,
  type AssetRow,
  type CurrencyCode,
  type MaybeBooked,
  type NamedAccount,
} from '@tably/domain';
import { depreciationEntry } from '@tably/ledger';
import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { and2, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import type { LedgerService } from '../ledger/ledger-service';
import type { StockDiscrepancy } from '../stock/levels';
import { businessNow } from './bank';

/*
 * The register of fixed assets (docs/phase-9-plan.md §10). What an asset cost and what it has lost are read from its own
 * record, their days from the entries they posted, so what is left equals 1500 less 1590 on any day.
 */

const {
  accounts,
  assetDepreciation,
  assetDisposals,
  depreciationRuns,
  fixedAssets,
  journalEntries,
  locations,
} = schema;

type Asset = typeof fixedAssets.$inferSelect;
type Disposal = typeof assetDisposals.$inferSelect;

/** Everything about the register of a business queues here. Taken before the bank's lock. */
export const lockAssets = (tx: Tx, businessId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`assets:${businessId}`}, 0))`);

export type AssetAccounts = Record<'cost' | 'lost' | 'expense' | 'result', NamedAccount>;

/** The four accounts, by what they are for: a business may have used the codes for something else. */
export async function assetAccounts(tx: Tx, businessId: string): Promise<AssetAccounts> {
  const rows = await tx
    .select({
      id: accounts.id,
      code: accounts.code,
      name: accounts.name,
      purpose: accounts.purpose,
    })
    .from(accounts)
    .where(and(eq(accounts.businessId, businessId), isNotNull(accounts.purpose)));
  const of = (purpose: AssetAccountPurpose): NamedAccount => {
    const a = rows.find((r) => r.purpose === purpose);
    if (!a)
      throw conflict('The chart of accounts has no accounts for fixed assets', 'LEDGER_NOT_READY');
    return { id: a.id, code: a.code, name: a.name };
  };
  return {
    cost: of('asset_cost'),
    lost: of('asset_lost'),
    expense: of('asset_expense'),
    result: of('asset_result'),
  };
}

// ─── Lines of the books an asset can stand for ───────────────────────────────

/** Entries an asset may come from: each can be undone or credited, and is guarded while an asset stands on it. */
const LINE_SOURCES = sql`('supplier_bill', 'expense', 'manual')`;
/** What the register posts itself. Their opposites keep the source. */
const ASSET_SOURCES = sql`('fixed_asset', 'fixed_asset_undo', 'depreciation', 'asset_disposal')`;

/** Given back by the supplier on the account of line `l` of entry `e`. */
const CREDITED = sql`case when e.source_type = 'supplier_bill' then coalesce((
    select sum(cl.credit_minor) from supplier_credits sc
      join journal_entries ce on ce.source_type = 'supplier_credit' and ce.source_id = sc.id::text
      join journal_lines cl on cl.entry_id = ce.id
    where sc.bill_id::text = e.source_id and cl.account_id = l.account_id), 0) else 0 end`;
/** What assets stand for already on line `l`. */
const TAKEN = sql`coalesce((select sum(f.cost_minor) from fixed_assets f
    where f.journal_line_id = l.id and f.undone_at is null), 0)`;

type LineRow = {
  line_id: string;
  entry_id: string;
  entry_no: number | null;
  day: string;
  description: string;
  memo: string | null;
  source: AssetLine['source'];
  source_id: string;
  location_id: string | null;
  account_id: string;
  code: string;
  name: string;
  amount: string;
  credited: string;
  taken: string;
};

const lineOf = (r: LineRow): AssetLine => ({
  lineId: r.line_id,
  entryId: r.entry_id,
  entryNo: Number(r.entry_no ?? 0),
  day: r.day,
  description: r.memo ? `${r.description} · ${r.memo}` : r.description,
  source: r.source,
  billId: r.source === 'supplier_bill' ? r.source_id : null,
  account: { id: r.account_id, code: r.code, name: r.name },
  locationId: r.location_id,
  amountMinor: Number(r.amount),
  leftMinor: Number(r.amount) - Number(r.credited) - Number(r.taken),
});

/**
 * Debits on these accounts that an asset can stand for: from a supplier bill, an expense or an entry typed by hand, and
 * not taken back since. Newest first.
 */
async function linesOn(
  tx: Tx,
  businessId: string,
  accountIds: readonly string[],
  where?: SQL,
  limit = 100,
): Promise<AssetLine[]> {
  if (accountIds.length === 0) return [];
  const ids = sql.join(
    accountIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const { rows } = await tx.execute<LineRow>(sql`
    select l.id as line_id, e.id as entry_id, e.entry_no, e.entry_date::text as day, e.description, l.memo,
      e.source_type as source, e.source_id, e.location_id, a.id as account_id, a.code, a.name,
      l.debit_minor as amount, ${CREDITED} as credited, ${TAKEN} as taken
    from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where e.business_id = ${businessId} and l.account_id in (${ids}) and l.debit_minor > 0
      and e.source_type in ${LINE_SOURCES} and e.reverses_entry_id is null
      and not exists (select 1 from journal_entries r where r.reverses_entry_id = e.id)
      ${where ?? sql``}
    order by e.entry_date desc, e.entry_no desc, l.line_no limit ${limit}`);
  return rows.map(lineOf);
}

/** The expense accounts something may have been booked on by mistake: those people choose themselves. */
export async function expenseAccountIds(tx: Tx, businessId: string): Promise<string[]> {
  const rows = await tx.select().from(accounts).where(eq(accounts.businessId, businessId));
  return rows.filter(isDrawerExpenseAccount).map((a) => a.id);
}

const LEFT = sql`l.debit_minor - ${CREDITED} - ${TAKEN}`;

/** Lines with something left to take; `q` looks in their words and amounts. */
export const freeLines = (tx: Tx, businessId: string, accountIds: readonly string[], q?: string) =>
  linesOn(
    tx,
    businessId,
    accountIds,
    sql`and ${LEFT} > 0 ${
      q
        ? sql`and strpos(lower(concat_ws(' ', e.description, l.memo, a.name, a.code,
            to_char(l.debit_minor / 100.0, 'FM999999999990.00'))), lower(${q.replaceAll(',', '')})) > 0`
        : sql``
    }`,
  );

export async function lineById(tx: Tx, businessId: string, lineId: string) {
  const { rows } = await tx.execute<{ account_id: string }>(
    sql`select account_id from journal_lines where id = ${lineId}`,
  );
  if (!rows[0]) return null;
  const found = await linesOn(tx, businessId, [rows[0].account_id], sql`and l.id = ${lineId}`);
  return found[0] ?? null;
}

/** Things in the books near `on` that cost the same: any of them could be this purchase. */
export async function maybeBooked(
  tx: Tx,
  businessId: string,
  costAccountId: string,
  costMinor: number,
  on: string,
): Promise<MaybeBooked> {
  const { from, to } = maybeBookedRange(on);
  const lines = await linesOn(
    tx,
    businessId,
    [costAccountId, ...(await expenseAccountIds(tx, businessId))],
    sql`and e.entry_date between ${from}::date and ${to}::date and ${LEFT} > 0
      and (${LEFT} = ${costMinor} or l.debit_minor = ${costMinor})`,
    10,
  );
  const same = await tx
    .select({ id: fixedAssets.id, name: fixedAssets.name, day: fixedAssets.onBooksFrom })
    .from(fixedAssets)
    .where(
      and(
        eq(fixedAssets.businessId, businessId),
        isNull(fixedAssets.undoneAt),
        eq(fixedAssets.costMinor, costMinor),
        sql`${fixedAssets.onBooksFrom} between ${from}::date and ${to}::date`,
      ),
    )
    .orderBy(asc(fixedAssets.onBooksFrom))
    .limit(10);
  return { lines, assets: same };
}

/** An entry cannot be taken back while an asset stands for one of its lines. */
export async function assertNoAssetOn(tx: Tx, businessId: string, entryId: string) {
  await lockAssets(tx, businessId);
  const { rows } = await tx.execute<{ name: string }>(sql`
    select f.name from fixed_assets f join journal_lines l on l.id = f.journal_line_id
    where l.entry_id = ${entryId} and f.undone_at is null order by f.created_at limit 1`);
  if (rows[0]) throw standsOn(rows[0].name);
}
const standsOn = (name: string) =>
  conflict(
    `The fixed asset “${name}” stands for this. Undo the asset first, and add it again afterwards`,
    'ASSET_REGISTERED',
  );

/** A credit note on a bill may take back only what no asset stands for. */
export async function assertCreditLeavesAssets(
  tx: Tx,
  businessId: string,
  credit: { billId: string; accountId: string; amountMinor: number },
) {
  await lockAssets(tx, businessId);
  const { rows } = await tx.execute<{ left: string; name: string | null }>(sql`
    select ${LEFT} as left, (select f.name from fixed_assets f
        where f.journal_line_id = l.id and f.undone_at is null order by f.created_at limit 1) as name
    from journal_lines l join journal_entries e on e.id = l.entry_id
    where e.business_id = ${businessId} and e.source_type = 'supplier_bill' and e.source_id = ${credit.billId}
      and e.reverses_entry_id is null and l.account_id = ${credit.accountId} and l.debit_minor > 0`);
  const row = rows[0];
  if (row?.name && credit.amountMinor > Number(row.left)) throw standsOn(row.name);
}

// ─── The register ────────────────────────────────────────────────────────────

export interface AssetMonth {
  n: number;
  month: string;
  amountMinor: number;
  /** Null: it lost nothing, so nothing was posted. */
  entryId: string | null;
  entryNo: number | null;
  day: string;
  lateOf: string | null;
}
export interface AssetFacts {
  asset: Asset;
  locationName: string;
  plan: AssetPlan;
  /** All that were posted, in order. */
  months: AssetMonth[];
  /** Newest last; at most the last one is live. */
  disposals: Disposal[];
  events: AssetEvent[];
  /** The latest day anything of it is in the books. */
  lastDay: string;
}

export const liveDisposal = (f: Pick<AssetFacts, 'disposals'>): Disposal | null =>
  f.disposals.find((d) => !d.undoneAt) ?? null;
export const lostOf = (f: Pick<AssetFacts, 'asset' | 'months'>): number =>
  f.asset.lostBeforeMinor + f.months.reduce((n, m) => n + m.amountMinor, 0);

/** The assets of a business (or some of them) with everything that happened to them. */
export async function loadAssets(
  tx: Tx,
  businessId: string,
  ids?: readonly string[],
): Promise<AssetFacts[]> {
  if (ids?.length === 0) return [];
  const rows = await tx
    .select({ asset: fixedAssets, locationName: locations.name })
    .from(fixedAssets)
    .innerJoin(locations, eq(locations.id, fixedAssets.locationId))
    .where(and2(eq(fixedAssets.businessId, businessId), ids && inArray(fixedAssets.id, [...ids])))
    .orderBy(asc(fixedAssets.onBooksFrom), asc(fixedAssets.createdAt), asc(fixedAssets.id));
  const losses = await tx
    .select({
      assetId: assetDepreciation.assetId,
      n: assetDepreciation.n,
      month: assetDepreciation.month,
      amountMinor: assetDepreciation.amountMinor,
      runDay: depreciationRuns.entryDate,
      entryId: journalEntries.id,
      entryNo: journalEntries.entryNo,
      day: journalEntries.entryDate,
      lateOf: journalEntries.lateOf,
    })
    .from(assetDepreciation)
    .innerJoin(depreciationRuns, eq(depreciationRuns.id, assetDepreciation.runId))
    .leftJoin(
      journalEntries,
      and(
        eq(journalEntries.businessId, businessId),
        eq(journalEntries.sourceType, 'depreciation'),
        eq(journalEntries.sourceId, sql`${depreciationRuns.id}::text`),
      ),
    )
    .where(
      and2(
        eq(assetDepreciation.businessId, businessId),
        ids && inArray(assetDepreciation.assetId, [...ids]),
      ),
    )
    .orderBy(asc(assetDepreciation.n));
  const gone = await tx
    .select()
    .from(assetDisposals)
    .where(
      and2(
        eq(assetDisposals.businessId, businessId),
        ids && inArray(assetDisposals.assetId, [...ids]),
      ),
    )
    .orderBy(asc(assetDisposals.createdAt), asc(assetDisposals.id));
  return rows.map(({ asset, locationName }) => {
    const months = losses
      .filter((l) => l.assetId === asset.id)
      .map((l) => ({
        n: l.n,
        month: l.month,
        amountMinor: l.amountMinor,
        entryId: l.amountMinor > 0 ? l.entryId : null,
        entryNo: l.amountMinor > 0 ? l.entryNo : null,
        day: l.day ?? l.runDay,
        lateOf: l.lateOf,
      }));
    const disposals = gone.filter((d) => d.assetId === asset.id);
    const events: AssetEvent[] = [
      { day: asset.onBooksFrom, costMinor: asset.costMinor, lostMinor: asset.lostBeforeMinor },
      ...months.map((m) => ({ day: m.day, costMinor: 0, lostMinor: m.amountMinor })),
      ...disposals.flatMap((d) => [
        { day: d.entryDate, costMinor: 0 - d.costMinor, lostMinor: 0 - d.lostMinor },
        ...(d.undoneOn
          ? [{ day: d.undoneOn, costMinor: d.costMinor, lostMinor: d.lostMinor }]
          : []),
      ]),
    ];
    if (asset.undoneOn)
      events.push({
        day: asset.undoneOn,
        costMinor: 0 - asset.costMinor,
        lostMinor: 0 - asset.lostBeforeMinor - months.reduce((n, m) => n + m.amountMinor, 0),
      });
    return {
      asset,
      locationName,
      plan: {
        costMinor: asset.costMinor,
        endValueMinor: asset.endValueMinor,
        lostBeforeMinor: asset.lostBeforeMinor,
        months: asset.months,
        firstMonth: asset.firstMonth,
      },
      months,
      disposals,
      events,
      lastDay: events.reduce((d, e) => (e.day > d ? e.day : d), asset.onBooksFrom),
    };
  });
}

/** An asset as it stood at the end of a day; null when it was not in the register yet. */
export function rowOn(f: AssetFacts, asOf: string): AssetRow | null {
  const { asset } = f;
  if (asset.onBooksFrom > asOf) return null;
  const held = heldOn(f.events, asOf);
  const posted = f.months.filter((m) => m.day <= asOf).length;
  const sale = f.disposals.find((d) => d.entryDate <= asOf && !(d.undoneOn && d.undoneOn <= asOf));
  const undone = asset.undoneOn !== null && asset.undoneOn <= asOf;
  const status = undone ? 'undone' : (sale?.kind ?? 'in_use');
  return {
    id: asset.id,
    name: asset.name,
    kind: asset.kind,
    note: asset.note,
    locationId: asset.locationId,
    locationName: f.locationName,
    how: asset.how,
    onBooksFrom: asset.onBooksFrom,
    status,
    closedOn: undone ? asset.undoneOn : (sale?.entryDate ?? null),
    months: asset.months,
    monthsPosted: posted,
    firstMonth: asset.firstMonth,
    boughtMinor: asset.costMinor,
    costMinor: held.costMinor,
    lostMinor: held.lostMinor,
    leftMinor: held.costMinor - held.lostMinor,
    nextLossMinor: status === 'in_use' ? monthLoss(f.plan, posted + 1) : 0,
  };
}

/**
 * The register beside accounts 1500 and 1590. 1500 is open to supplier bills and to entries typed by hand, so what is
 * there and not in the register yet is a figure of its own: both together = the accounts, to the cent.
 */
export async function assetsAgainstBooks(
  tx: Tx,
  businessId: string,
  of: Pick<AssetAccounts, 'cost' | 'lost'>,
  facts: readonly AssetFacts[],
  asOf?: string,
) {
  const { rows } = await tx.execute<{ cost: string; lost: string; elsewhere: string }>(sql`
    select
      coalesce(sum(l.debit_minor - l.credit_minor) filter (where l.account_id = ${of.cost.id}), 0) as cost,
      coalesce(sum(l.credit_minor - l.debit_minor) filter (where l.account_id = ${of.lost.id}), 0) as lost,
      coalesce(sum(l.debit_minor - l.credit_minor) filter (where l.account_id = ${of.cost.id}
        and coalesce(e.source_type, '') not in ${ASSET_SOURCES}), 0) as elsewhere
    from journal_lines l join journal_entries e on e.id = l.entry_id
    where e.business_id = ${businessId} and l.account_id in (${of.cost.id}, ${of.lost.id})
      ${asOf ? sql`and e.entry_date <= ${asOf}::date` : sql``}`);
  const until = asOf ?? '9999-12-31';
  const held = facts.map((f) => heldOn(f.events, until));
  const registerCostMinor = held.reduce((n, h) => n + h.costMinor, 0);
  const registerLostMinor = held.reduce((n, h) => n + h.lostMinor, 0);
  // An asset that came from a line of 1500 stands for that much of it, also after it was sold.
  const standsFor = facts
    .filter(
      ({ asset: a }) =>
        a.how === 'booked' && a.onBooksFrom <= until && !(a.undoneOn && a.undoneOn <= until),
    )
    .reduce((n, f) => n + f.asset.costMinor, 0);
  const costMinor = Number(rows[0]!.cost);
  const lostMinor = Number(rows[0]!.lost);
  const notInRegisterMinor = Number(rows[0]!.elsewhere) - standsFor;
  return {
    costMinor,
    lostMinor,
    registerCostMinor,
    registerLostMinor,
    notInRegisterMinor,
    matches:
      registerCostMinor + notInRegisterMinor === costMinor && registerLostMinor === lostMinor,
  };
}

/** The hourly check of the same. */
export async function reconcileAssets(tx: Tx, businessId: string): Promise<StockDiscrepancy[]> {
  const facts = await loadAssets(tx, businessId);
  if (facts.length === 0) return [];
  const of = await assetAccounts(tx, businessId);
  const s = await assetsAgainstBooks(tx, businessId, of, facts);
  return s.matches
    ? []
    : [
        {
          what: 'fixed_assets_vs_ledger',
          detail: `Fixed assets: ${formatMinor(s.registerCostMinor)} of cost and ${formatMinor(s.registerLostMinor)} lost in the register, ${formatMinor(s.notInRegisterMinor)} not in it yet; ${formatMinor(s.costMinor)} on ${of.cost.code} and ${formatMinor(s.lostMinor)} on ${of.lost.code}`,
        },
      ];
}

// ─── The months ──────────────────────────────────────────────────────────────

export interface MonthsFor {
  orgId: string;
  businessId: string;
  currency: CurrencyCode;
  places: readonly { id: string; today: string }[];
}

/**
 * Posts every month that has ended and is not posted: one entry per venue, month and day, for all its assets. The caller
 * holds `lockAssets`; the database refuses an asset's month a second time whatever happens. With `sold`, only that
 * asset's, and none from the month of its sale on.
 */
export async function postDueMonths(
  tx: Tx,
  ledger: LedgerService,
  b: MonthsFor,
  sold?: { assetId: string; month: string },
): Promise<number> {
  const facts = await loadAssets(tx, b.businessId, sold && [sold.assetId]);
  const groups = new Map<
    string,
    {
      locationId: string;
      month: string;
      day: string;
      rows: { assetId: string; n: number; amountMinor: number }[];
    }
  >();
  for (const f of facts) {
    if (f.asset.undoneAt || liveDisposal(f)) continue;
    const place = b.places.find((p) => p.id === f.asset.locationId);
    if (!place) continue;
    const back = f.disposals.map((d) => d.undoneOn ?? '').sort();
    const notBefore = [f.asset.onBooksFrom, ...back].sort().at(-1)!;
    const due = dueLosses(f.plan, f.months.length, place.today, sold?.month);
    due.forEach((d, i) => {
      const day = lossDay(d.month, notBefore);
      const key = `${d.month}|${day}|${place.id}`;
      const group = groups.get(key) ?? { locationId: place.id, month: d.month, day, rows: [] };
      group.rows.push({
        assetId: f.asset.id,
        n: f.months.length + i + 1,
        amountMinor: d.amountMinor,
      });
      groups.set(key, group);
    });
  }
  if (groups.size === 0) return 0;
  const of = await assetAccounts(tx, b.businessId);
  for (const [, g] of [...groups].sort(([x], [y]) => x.localeCompare(y))) {
    const base = { orgId: b.orgId, businessId: b.businessId };
    const [run] = await tx
      .insert(depreciationRuns)
      .values({
        ...base,
        locationId: g.locationId,
        month: g.month,
        entryDate: g.day,
        totalMinor: g.rows.reduce((n, r) => n + r.amountMinor, 0),
      })
      .returning({ id: depreciationRuns.id });
    await tx
      .insert(assetDepreciation)
      .values(g.rows.map((r) => ({ ...base, runId: run!.id, month: g.month, ...r })));
    const entry = depreciationEntry({
      ...base,
      locationId: g.locationId,
      entryDate: g.day,
      currency: b.currency,
      runId: run!.id,
      month: monthLabel(g.month),
      amounts: g.rows.map((r) => r.amountMinor),
      expenseAccountId: of.expense.id,
      lostAccountId: of.lost.id,
    });
    if (entry) await ledger.postInTx(tx, entry);
  }
  return groups.size;
}

/** The job: every business with a month to post, each in a transaction of its own, so one that fails stops no other. */
export async function postEveryMonth(
  db: Db,
  ledger: LedgerService,
  only?: { businessId: string },
): Promise<{ posted: number; failed: number; errors: string[] }> {
  const { rows } = await db.execute<{ org_id: string; business_id: string }>(
    sql`select org_id, business_id from fixed_asset_targets()`,
  );
  const out = { posted: 0, failed: 0, errors: [] as string[] };
  for (const t of rows) {
    if (only && t.business_id !== only.businessId) continue;
    try {
      out.posted += await withTenant(db, t.org_id, async (tx) => {
        await lockAssets(tx, t.business_id);
        const b = await businessNow(tx, t.business_id);
        return postDueMonths(tx, ledger, { ...b, orgId: t.org_id, businessId: t.business_id });
      });
    } catch (error) {
      out.failed += 1;
      out.errors.push(String((error as Error)?.message ?? error).slice(0, 300));
    }
  }
  return out;
}

/** What the month of a day posts for the assets in use then, and whether it did. */
export function monthOf(facts: readonly AssetFacts[], asOf: string, locationId?: string) {
  const month = asOf.slice(0, 7);
  const last = monthDays(month).to;
  let lossMinor = 0;
  let waiting = false;
  for (const f of facts) {
    if (locationId && f.asset.locationId !== locationId) continue;
    const done = f.months.find((m) => m.month === month);
    if (done) lossMinor += f.asset.undoneAt ? 0 : done.amountMinor;
    else if (!f.asset.undoneAt && !liveDisposal(f)) {
      const next = dueLosses(f.plan, f.months.length, last).find((d) => d.month === month);
      lossMinor += next?.amountMinor ?? 0;
      waiting ||= (next?.amountMinor ?? 0) > 0;
    }
  }
  return { month, lossMinor, posted: !waiting };
}
