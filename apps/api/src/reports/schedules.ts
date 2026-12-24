import { schema } from '@tably/db/pg';
import {
  balanceSheetLines,
  coveredDays,
  coversRows,
  csvOf,
  inventoryRows,
  itemRows,
  kitchenRows,
  nextRun,
  PAYMENTS_MAX_LIMIT,
  paymentRows,
  profitLossExtras,
  type PaymentList,
  profitLossLines,
  reportIsConsolidated,
  reportNeedsLocation,
  reportPermission,
  REPORTS,
  salesRows,
  salesTaxRows,
  labourRows,
  staffRows,
  statementCsv,
  tradingDay,
  complimentaryRows,
  voidsRows,
  type BalanceSheetReport,
  type ComplimentaryReport,
  type CoversReport,
  type InventoryReport,
  type InventoryReportTab,
  type KitchenReport,
  type ProfitLoss,
  type ReportKey,
  type SalesItemsReport,
  type SalesReport,
  type SalesStaffReport,
  type SalesTaxReport,
  type LabourReport,
  type ScheduleCadence,
  type ScheduleCovers,
  type VoidsRefundsReport,
} from '@tably/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import type { Mailer } from '../mail';

const { businesses, locations, memberships, organisations, reportSchedules, roles, users } = schema;

/** Answers a GET of the API as somebody (`null` when they may not see it): the reports' own rules decide. */
export type FetchAs = <T>(claims: AccessClaims, path: string) => Promise<T | null>;

export type ScheduleRow = typeof reportSchedules.$inferSelect;

/** The clock and trading day a schedule follows: its location's, or the business's first venue. */
export async function scheduleClock(
  tx: Tx,
  s: { businessId: string; locationId: string | null },
): Promise<{ timezone: string; dayRolloverHour: number; name: string | null }> {
  const [row] = await tx
    .select({
      timezone: locations.timezone,
      dayRolloverHour: locations.dayRolloverHour,
      name: locations.name,
    })
    .from(locations)
    .where(s.locationId ? eq(locations.id, s.locationId) : eq(locations.businessId, s.businessId))
    .orderBy(sql`${locations.kind} = 'venue' desc`, asc(locations.name))
    .limit(1);
  return {
    timezone: row?.timezone ?? 'America/New_York',
    dayRolloverHour: row?.dayRolloverHour ?? 4,
    name: s.locationId ? (row?.name ?? null) : null,
  };
}

const INVENTORY_TAB: Partial<Record<ReportKey, InventoryReportTab>> = {
  'stock-value': 'value',
  'theoretical-actual': 'theoretical',
  waste: 'waste',
};

/** One report for one person: the CSV's rows, or null when they may not see it. */
async function rowsFor(
  fetchAs: FetchAs,
  claims: AccessClaims,
  s: Pick<ScheduleRow, 'businessId' | 'locationId'> & { reportKey: ReportKey },
  days: { from: string; to: string },
): Promise<string[][] | null> {
  const biz = `/businesses/${s.businessId}`;
  const q = new URLSearchParams({
    ...days,
    ...(s.locationId ? { locationId: s.locationId } : {}),
  }).toString();
  const get = async <T>(path: string, rows: (r: T) => string[][]) => {
    const report = await fetchAs<T>(claims, path);
    return report ? rows(report) : null;
  };
  switch (s.reportKey) {
    case 'sales-summary':
      return get<SalesReport>(`${biz}/sales-summary?${q}&compare=none`, salesRows);
    case 'sales-items':
      return get<SalesItemsReport>(`${biz}/sales-items?${q}`, itemRows);
    case 'sales-staff':
      return get<SalesStaffReport>(`${biz}/sales-staff?${q}`, staffRows);
    case 'payments': {
      // The report comes in pages: this file is the whole of it.
      const page = (offset: number) =>
        fetchAs<PaymentList>(
          claims,
          `${biz}/payments?${q}&limit=${PAYMENTS_MAX_LIMIT}&offset=${offset}`,
        );
      const list = await page(0);
      if (!list) return null;
      while (list.rows.length < list.total) {
        const next = await page(list.rows.length);
        if (!next?.rows.length) break;
        list.rows.push(...next.rows);
      }
      return paymentRows(list);
    }
    case 'covers':
      return get<CoversReport>(`${biz}/covers?${q}`, coversRows);
    case 'kitchen-times':
      return get<KitchenReport>(`${biz}/kitchen-times?${q}`, kitchenRows);
    case 'complimentary':
      return get<ComplimentaryReport>(`${biz}/complimentary?${q}`, complimentaryRows);
    case 'voids-refunds':
      return get<VoidsRefundsReport>(`${biz}/voids-refunds?${q}`, voidsRows);
    case 'stock-value':
    case 'theoretical-actual':
    case 'waste': {
      // Inventory reports know two spans: the last 7 or the last 30 days.
      const range = Date.parse(days.to) - Date.parse(days.from) > 7 * 86_400_000 ? '30d' : '7d';
      const tab = INVENTORY_TAB[s.reportKey]!;
      return get<InventoryReport>(
        `/locations/${s.locationId}/inventory-report?range=${range}`,
        (r) => inventoryRows(r, tab),
      );
    }
    case 'profit-loss':
      return get<ProfitLoss>(`${biz}/profit-loss?${q}&compare=previous`, (r) =>
        statementCsv(
          profitLossLines(r),
          r.columns.map((c) => c.label),
          profitLossExtras(r),
        ),
      );
    case 'balance-sheet':
      return get<BalanceSheetReport>(`${biz}/balance-sheet?asOf=${days.to}`, (r) =>
        statementCsv(
          balanceSheetLines(r),
          r.columns.map((c) => c.label),
        ),
      );
    case 'sales-tax':
      return get<SalesTaxReport>(`${biz}/sales-tax?month=${days.to.slice(0, 7)}`, salesTaxRows);
    case 'labour':
      return get<LabourReport>(`${biz}/labour-report?${q}`, labourRows);
  }
}

/** The report in HQ, on the same days. */
function hqLink(
  hqUrl: string,
  s: { reportKey: ReportKey; locationId: string | null },
  days: { from: string; to: string },
) {
  const url = new URL(REPORTS.find((r) => r.key === s.reportKey)!.path, hqUrl);
  if (s.reportKey === 'sales-tax') url.searchParams.set('month', days.to.slice(0, 7));
  else if (s.reportKey === 'balance-sheet') url.searchParams.set('asOf', days.to);
  else if (!reportNeedsLocation(s.reportKey)) {
    url.searchParams.set('range', 'custom');
    url.searchParams.set('from', days.from);
    url.searchParams.set('to', days.to);
    if (s.locationId) url.searchParams.set('location', s.locationId);
  }
  return url.toString();
}

const spanText = (d: { from: string; to: string }) =>
  d.from === d.to ? d.from : `${d.from} to ${d.to}`;

/** Sends one schedule to everyone on it who may see the report. Returns what went wrong, in words, or null. */
export async function sendSchedule(
  db: Db,
  deps: { mailer: Mailer; fetchAs: FetchAs; hqUrl: string },
  s: ScheduleRow,
  runAt: Date,
): Promise<string | null> {
  const reportKey = s.reportKey as ReportKey;
  const report = REPORTS.find((r) => r.key === reportKey)!;
  const { people, clock, businessName } = await withTenant(db, s.orgId, async (tx) => {
    const rows = await tx
      .select({
        membershipId: memberships.id,
        userId: users.id,
        epoch: users.sessionEpoch,
        name: users.displayName,
        email: users.email,
        active: sql<boolean>`${memberships.isActive} and ${users.isActive}`,
        businessId: memberships.businessId,
        locationId: memberships.locationId,
        roleKey: roles.key,
        permissions: roles.permissions,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .where(inArray(memberships.id, s.membershipIds))
      .orderBy(asc(users.displayName));
    const [biz] = await tx
      .select({ name: businesses.name })
      .from(businesses)
      .innerJoin(organisations, eq(organisations.id, businesses.orgId))
      .where(eq(businesses.id, s.businessId));
    return { people: rows, clock: await scheduleClock(tx, s), businessName: biz?.name ?? '' };
  });
  const today = tradingDay(runAt, clock.timezone, clock.dayRolloverHour);
  const days = coveredDays(s.covers as ScheduleCovers, today);
  const target = { businessId: s.businessId, locationId: s.locationId, reportKey };
  const where = clock.name ?? (reportIsConsolidated(reportKey) ? businessName : 'all locations');
  const span = spanText(days);
  const link = hqLink(deps.hqUrl, target, days);
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const p of people) {
    const claims: AccessClaims = {
      sub: p.userId,
      typ: 'user',
      org: s.orgId,
      mid: p.membershipId,
      bid: p.businessId,
      lid: p.locationId,
      role: p.roleKey,
      perms: p.permissions,
      ep: p.epoch,
    };
    try {
      const allowed =
        p.active && p.email !== null && p.permissions.includes(reportPermission(reportKey));
      const rows = allowed ? await rowsFor(deps.fetchAs, claims, target, days) : null;
      if (!rows || !p.email) {
        skipped.push(p.name);
        continue;
      }
      await deps.mailer.send({
        to: p.email,
        subject: `${report.name}, ${where}: ${span}`,
        text: [
          `Hello ${p.name},`,
          '',
          `Here is ${report.name} for ${where}, ${span}, as a CSV.`,
          '',
          `Open it in Tably: ${link}`,
          '',
          `You get this because ${s.createdByName} scheduled it for you in Tably HQ > Reports.`,
        ].join('\n'),
        attachments: [
          {
            filename: `${reportKey}-${days.from}-to-${days.to}.csv`,
            contentType: 'text/csv; charset=utf-8',
            content: csvOf(rows),
          },
        ],
        idempotencyKey: `${s.id}/${runAt.getTime()}/${p.membershipId}`,
      });
    } catch {
      // One person's failure must not keep it from the others. No address or report content in the reason.
      failed.push(p.name);
    }
  }
  const problems = [
    failed.length ? `Not sent to ${failed.join(', ')}: the e-mail or the report failed` : null,
    skipped.length
      ? `${skipped.join(', ')} may not see this report or can no longer sign in`
      : null,
  ].filter((x): x is string => x !== null);
  return problems.length ? problems.join('. ') : null;
}

/**
 * The schedule job: everything due now. A schedule is claimed (its next time set) before anything is sent, so two API
 * processes, or a crash half way, never send it twice; a send missed while the API was down goes out once, late.
 */
export async function sendDueReports(
  db: Db,
  deps: { mailer: Mailer; fetchAs: FetchAs; hqUrl: string },
  now = new Date(),
): Promise<{ sent: number; problems: number }> {
  const due = await db.execute<{ org_id: string; id: string }>(
    sql`select org_id, id from report_schedule_targets(${now.toISOString()}::timestamptz)`,
  );
  let sent = 0;
  let problems = 0;
  for (const t of due.rows) {
    const claimed = await withTenant(db, t.org_id, async (tx) => {
      const [row] = await tx
        .select()
        .from(reportSchedules)
        .where(
          and(
            eq(reportSchedules.id, t.id),
            sql`${reportSchedules.nextRunAt} <= ${now.toISOString()}::timestamptz`,
          ),
        )
        .for('update', { skipLocked: true });
      if (!row) return null;
      const { timezone } = await scheduleClock(tx, row);
      const cadence = row.cadence as ScheduleCadence;
      await tx
        .update(reportSchedules)
        .set({ nextRunAt: nextRun({ ...row, cadence }, timezone, now) })
        .where(eq(reportSchedules.id, row.id));
      return row;
    });
    if (!claimed) continue;
    const problem = await sendSchedule(db, deps, claimed, claimed.nextRunAt).catch(
      () => 'The report could not be sent',
    );
    await withTenant(db, t.org_id, (tx) =>
      tx
        .update(reportSchedules)
        .set({ lastSentAt: now, lastProblem: problem })
        .where(eq(reportSchedules.id, claimed.id)),
    );
    sent++;
    if (problem) problems++;
  }
  return { sent, problems };
}
