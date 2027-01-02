import { schema } from '@tably/db/pg';
import {
  complimentaryTables,
  discountTables,
  coveredDays,
  coversTables,
  itemTables,
  kitchenReprintTables,
  kitchenTables,
  labourTables,
  modifierTables,
  nextRun,
  PAYMENTS_MAX_LIMIT,
  paymentTables,
  purchasingSpendTables,
  reportIsConsolidated,
  reportNeedsLocation,
  reportPermission,
  REPORTS,
  salesTables,
  sectionTables,
  staffTables,
  tradingDay,
  voidsTables,
  type BalanceSheetReport,
  tableOrdersTables,
  type TableOrdersReport,
  type ComplimentaryReport,
  type DiscountsReport,
  type CoversReport,
  type InventoryReport,
  type InventoryReportTab,
  type ItemsWithoutCost,
  type KitchenReport,
  type KitchenReprintsReport,
  type LabourReport,
  type ModifierReport,
  type PaymentList,
  type ProfitLoss,
  type PurchasingSpend,
  type ReportFormat,
  type ReportKey,
  type ReportTable,
  type SalesItemsReport,
  type SalesReport,
  type SalesStaffReport,
  type SalesTaxReport,
  type ScheduleCadence,
  type ScheduleCovers,
  type SectionReport,
  type CashFlowReport,
  type SupplierAging,
  type VoidsRefundsReport,
} from '@tably/domain';
import {
  balanceSheetParts,
  inventoryParts,
  itemsWithoutCostParts,
  profitLossParts,
  rangeParts,
  reportDocument,
  reportFile,
  salesTaxParts,
  cashFlowParts,
  supplierAgingParts,
  WHOLE_BUSINESS,
  type ReportParts,
} from '@tably/report-files';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import type { Mailer } from '../mail';
import { loadReportHeader } from './header';

const { locations, memberships, reportSchedules, roles, users } = schema;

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

/** One report for one person: what its file holds, or null when they may not see it. */
async function partsFor(
  fetchAs: FetchAs,
  claims: AccessClaims,
  s: Pick<ScheduleRow, 'businessId' | 'locationId'> & { reportKey: ReportKey },
  days: { from: string; to: string },
  locationName: string | null,
): Promise<ReportParts | null> {
  const biz = `/businesses/${s.businessId}`;
  const q = new URLSearchParams({
    ...days,
    ...(s.locationId ? { locationId: s.locationId } : {}),
  }).toString();
  const get = async <T>(path: string, parts: (r: T) => ReportParts) => {
    const report = await fetchAs<T>(claims, path);
    return report ? parts(report) : null;
  };
  /** The reports over the schedule's days and locations. */
  const ranged = <T extends Parameters<typeof rangeParts>[1]>(
    path: string,
    tables: (r: T) => ReportTable[],
  ) =>
    get<T>(`${biz}/${path}`, (r) =>
      rangeParts(REPORTS.find((x) => x.key === s.reportKey)!.name, r, tables(r)),
    );
  switch (s.reportKey) {
    case 'sales-summary':
      return ranged<SalesReport>(`sales-summary?${q}&compare=none`, salesTables);
    case 'sales-items':
      return ranged<SalesItemsReport>(`sales-items?${q}`, itemTables);
    case 'sales-staff':
      return ranged<SalesStaffReport>(`sales-staff?${q}`, staffTables);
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
      return rangeParts('Payments', list, paymentTables(list));
    }
    case 'sales-sections':
      return ranged<SectionReport>(`sales-sections?${q}`, sectionTables);
    case 'sales-modifiers':
      return ranged<ModifierReport>(`sales-modifiers?${q}`, modifierTables);
    case 'purchasing-spend':
      return ranged<PurchasingSpend>(`purchasing-spend?${q}`, purchasingSpendTables);
    case 'items-without-cost':
      return get<ItemsWithoutCost>(
        `/locations/${s.locationId}/items-without-cost`,
        itemsWithoutCostParts,
      );
    case 'covers':
      return ranged<CoversReport>(`covers?${q}`, coversTables);
    case 'kitchen-times':
      return ranged<KitchenReport>(`kitchen-times?${q}`, kitchenTables);
    case 'complimentary':
      return ranged<ComplimentaryReport>(`complimentary?${q}`, complimentaryTables);
    case 'discounts':
      return ranged<DiscountsReport>(`discounts-given?${q}`, discountTables);
    case 'table-orders':
      return ranged<TableOrdersReport>(`table-orders-report?${q}`, tableOrdersTables);
    case 'voids-refunds':
      return ranged<VoidsRefundsReport>(`voids-refunds?${q}`, (r) => voidsTables(r));
    case 'stock-value':
    case 'theoretical-actual':
    case 'waste': {
      // Inventory reports know two spans: the last 7 or the last 30 days.
      const range = Date.parse(days.to) - Date.parse(days.from) > 7 * 86_400_000 ? '30d' : '7d';
      const tab = INVENTORY_TAB[s.reportKey]!;
      return get<InventoryReport>(
        `/locations/${s.locationId}/inventory-report?range=${range}`,
        (r) => inventoryParts(r, tab, locationName ?? ''),
      );
    }
    case 'profit-loss':
      return get<ProfitLoss>(`${biz}/profit-loss?${q}&compare=previous`, (r) =>
        profitLossParts(r, locationName ?? WHOLE_BUSINESS),
      );
    case 'balance-sheet':
      return get<BalanceSheetReport>(`${biz}/balance-sheet?asOf=${days.to}`, balanceSheetParts);
    case 'sales-tax':
      return get<SalesTaxReport>(`${biz}/sales-tax?month=${days.to.slice(0, 7)}`, salesTaxParts);
    case 'cash-flow':
      return get<CashFlowReport>(`${biz}/cash-flow?${q}`, cashFlowParts);
    case 'supplier-aging':
      return get<SupplierAging>(
        `${biz}/supplier-aging?asOf=${days.to}${s.locationId ? `&locationId=${s.locationId}` : ''}`,
        supplierAgingParts,
      );
    // Never sent: it holds guests' names (`reportCanBeSent`).
    case 'customer-ledger':
    case 'write-offs':
    case 'staff-credit':
    case 'credit-transfers':
      return null;
    case 'kitchen-reprints':
      return ranged<KitchenReprintsReport>(`kitchen-reprints?${q}`, kitchenReprintTables);
    case 'labour':
      return ranged<LabourReport>(`labour-report?${q}`, labourTables);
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
  else if (s.reportKey === 'supplier-aging') {
    url.searchParams.set('asOf', days.to);
    if (s.locationId) url.searchParams.set('location', s.locationId);
  } else if (!reportNeedsLocation(s.reportKey)) {
    url.searchParams.set('range', 'custom');
    url.searchParams.set('from', days.from);
    url.searchParams.set('to', days.to);
    if (s.locationId) url.searchParams.set('location', s.locationId);
  }
  return url.toString();
}

const spanText = (d: { from: string; to: string }) =>
  d.from === d.to ? d.from : `${d.from} to ${d.to}`;

const ATTACHED_AS: Record<ReportFormat, string> = {
  csv: 'as a CSV',
  xlsx: 'as an Excel file',
  pdf: 'as a PDF',
};

/** Sends one schedule to everyone on it who may see the report. Returns what went wrong, in words, or null. */
export async function sendSchedule(
  db: Db,
  deps: { mailer: Mailer; fetchAs: FetchAs; hqUrl: string },
  s: ScheduleRow,
  runAt: Date,
): Promise<string | null> {
  const reportKey = s.reportKey as ReportKey;
  const report = REPORTS.find((r) => r.key === reportKey)!;
  const { people, clock, header } = await withTenant(db, s.orgId, async (tx) => {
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
    const header = await loadReportHeader(tx, s.businessId, s.locationId);
    return { people: rows, clock: await scheduleClock(tx, s), header };
  });
  const today = tradingDay(runAt, clock.timezone, clock.dayRolloverHour);
  const days = coveredDays(s.covers as ScheduleCovers, today);
  const target = { businessId: s.businessId, locationId: s.locationId, reportKey };
  const where =
    clock.name ?? (reportIsConsolidated(reportKey) ? header.businessName : 'all locations');
  const span = spanText(days);
  const link = hqLink(deps.hqUrl, target, days);
  const format = s.format as ReportFormat;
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
      const parts = allowed ? await partsFor(deps.fetchAs, claims, target, days, clock.name) : null;
      if (!parts || !p.email) {
        skipped.push(p.name);
        continue;
      }
      const file = await reportFile(format, reportDocument(parts, header));
      await deps.mailer.send({
        to: p.email,
        subject: `${report.name}, ${where}: ${span}`,
        text: [
          `Hello ${p.name},`,
          '',
          `Here is ${report.name} for ${where}, ${span}, ${ATTACHED_AS[format]}.`,
          '',
          `Open it in Tably: ${link}`,
          '',
          `You get this because ${s.createdByName} scheduled it for you in Tably HQ > Reports.`,
        ].join('\n'),
        attachments: [
          {
            filename: `${reportKey}-${days.from}-to-${days.to}.${format}`,
            contentType: file.contentType,
            content: file.body,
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
