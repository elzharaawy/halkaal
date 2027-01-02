import { schema } from '@tably/db/pg';
import {
  allocate,
  errorResponseSchema,
  money,
  PAYROLL_EXPORT_KEYS,
  PAYROLL_EXPORTS,
  payrollExportSchema,
  payrollImportInputSchema,
  payrollPeriodsSchema,
  payRunSchema,
  PLAIN_PAYROLL_COLUMNS,
  plainPayrollRows,
  reversePayRunSchema,
  uuidSchema,
  type CurrencyCode,
  type PayRun,
  type PayRunLine,
  type PayRunStatus,
} from '@tably/domain';
import {
  payrollAmountsProblem,
  payrollBankMinor,
  payrollEntry,
  sumPayroll,
  type PayrollAmounts,
} from '@tably/ledger';
import { and, asc, desc, eq, inArray, isNull, like, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { assertNotRepaidFrom } from '../customers/staff-accounts';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { nameOf, tipsForPayroll } from '../finance/bank';
import { leaveSecondsBetween } from '../labour/leave';
import type { LedgerService } from '../ledger/ledger-service';
import { timeSheetOf } from './timesheets';

/*
 * Pay runs (phase 6 slice 7, docs/phase-6-plan.md §7 and §13): a pay period's payroll once its timesheets are approved
 * and the period locked. Tably sends hours, leave and tips (the plain CSV; the Gusto file waits for Gusto's template),
 * imports the provider's results and posts them, one entry per location, dated the pay date. `payroll:run`,
 * business-wide.
 */

const {
  accounts,
  bankStatementLines,
  bankStatements,
  businesses,
  journalEntries,
  journalLines,
  locations,
  memberships,
  payPeriods,
  payRunImports,
  payRunLines,
  payRunResults,
  payRuns,
  tipPayouts,
  users,
} = schema;

/** Who may reverse a posted pay run: the owner or a Payroll admin (never a custom role given payroll:run). */
const REVERSING_ROLES = ['owner', 'payroll_admin'];
const mayReverse = (c: AccessClaims, businessId: string) =>
  REVERSING_ROLES.includes(c.role) && !c.lid && (!c.bid || c.bid === businessId);

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const reversedRun = () =>
  conflict(
    'This pay run was reversed and stays as it is: make the corrected run from the pay period',
    'PAY_RUN_REVERSED',
  );

type PeriodRow = typeof payPeriods.$inferSelect;
type RunRow = typeof payRuns.$inferSelect;
type ImportRow = typeof payRunImports.$inferSelect;
type ResultRow = typeof payRunResults.$inferSelect;

const AMOUNT_KEYS = [
  'grossMinor',
  'tipsMinor',
  'employeeTaxesMinor',
  'deductionsMinor',
  'netMinor',
  'employerTaxesMinor',
  'employerBenefitsMinor',
] as const;
const amountsOf = (r: ResultRow): PayrollAmounts => ({
  grossMinor: r.grossMinor,
  tipsMinor: r.tipsMinor,
  employeeTaxesMinor: r.employeeTaxesMinor,
  deductionsMinor: r.deductionsMinor,
  netMinor: r.netMinor,
  employerTaxesMinor: r.employerTaxesMinor,
  employerBenefitsMinor: r.employerBenefitsMinor,
});

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const periodLabel = (p: PeriodRow) =>
  `${DAY.format(new Date(`${p.startsOn}T00:00:00Z`))} – ${DAY.format(new Date(`${p.endsOn}T00:00:00Z`))}`;

export const payrollRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const payroll = app.requirePermission('payroll:run');

  async function periodFor(tx: Tx, c: AccessClaims, id: string) {
    const [period] = await tx.select().from(payPeriods).where(eq(payPeriods.id, id));
    if (!period) throw notFound('Pay period not found');
    assertBusinessWide(c, period.businessId);
    const [run] = await tx
      .select()
      .from(payRuns)
      .where(and(eq(payRuns.payPeriodId, period.id), ne(payRuns.status, 'reversed')));
    return { period, run: run ?? null };
  }

  async function runFor(tx: Tx, c: AccessClaims, id: string) {
    const [run] = await tx.select().from(payRuns).where(eq(payRuns.id, id)).for('update');
    if (!run) throw notFound('Pay run not found');
    const [period] = await tx.select().from(payPeriods).where(eq(payPeriods.id, run.payPeriodId));
    assertBusinessWide(c, run.businessId);
    return { run, period: period! };
  }

  /**
   * What Tably knows of the period, per person and location: hours from the approved timesheets, approved leave by
   * kind, tips earned (card tips capped at what is still owed there), and the gross estimate.
   */
  async function liveLines(tx: Tx, period: PeriodRow): Promise<PayRunLine[]> {
    const places = await tx
      .select()
      .from(locations)
      .where(eq(locations.businessId, period.businessId))
      .orderBy(asc(locations.name));
    const leave = await leaveSecondsBetween(tx, period.businessId, period.startsOn, period.endsOn);
    const lines = new Map<string, PayRunLine>();
    const lineOf = (membershipId: string, place: (typeof places)[number]) => {
      const key = `${membershipId}:${place.id}`;
      let l = lines.get(key);
      if (!l)
        lines.set(
          key,
          (l = {
            membershipId,
            name: '',
            locationId: place.id,
            locationName: place.name,
            regularSeconds: 0,
            overtimeSeconds: 0,
            ptoSeconds: 0,
            sickSeconds: 0,
            unpaidSeconds: 0,
            grossEstimateMinor: 0,
            cardTipsMinor: 0,
            cashTipsMinor: 0,
          }),
        );
      return l;
    };
    for (const place of places) {
      const sheet = await timeSheetOf(tx, place, period, true);
      for (const e of sheet.entries) {
        const l = lineOf(e.row.membershipId, place);
        l.regularSeconds += e.split.regularSeconds;
        l.overtimeSeconds += e.split.overtimeSeconds + e.split.doubleTimeSeconds;
        l.grossEstimateMinor =
          l.grossEstimateMinor === null || e.gross === null ? null : l.grossEstimateMinor + e.gross;
      }
      const tips = await tipsForPayroll(tx, place, period.startsOn, period.endsOn);
      for (const [mid, t] of tips) {
        const card = Math.max(0, Math.min(t.cardMinor, t.owedMinor));
        const cash = Math.max(0, t.cashMinor);
        if (card === 0 && cash === 0) continue;
        const l = lineOf(mid, place);
        l.cardTipsMinor += card;
        l.cashTipsMinor += cash;
      }
      for (const [key, kinds] of leave) {
        const [mid, lid] = key.split(':');
        if (lid !== place.id || !mid) continue;
        const l = lineOf(mid, place);
        l.ptoSeconds += kinds.pto;
        l.sickSeconds += kinds.sick;
        l.unpaidSeconds += kinds.unpaid;
      }
    }
    const ids = [...new Set([...lines.values()].map((l) => l.membershipId))];
    const names = ids.length
      ? await tx
          .select({ id: memberships.id, name: users.displayName })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(inArray(memberships.id, ids))
      : [];
    const nameBy = new Map(names.map((n) => [n.id, n.name]));
    return [...lines.values()].map((l) => ({
      ...l,
      name: nameBy.get(l.membershipId) ?? 'Someone',
    }));
  }

  async function storedLines(tx: Tx, run: RunRow): Promise<PayRunLine[]> {
    const rows = await tx.select().from(payRunLines).where(eq(payRunLines.payRunId, run.id));
    return rows.map((r) => ({
      membershipId: r.membershipId,
      name: r.name,
      locationId: r.locationId,
      locationName: r.locationName,
      regularSeconds: r.regularSeconds,
      overtimeSeconds: r.overtimeSeconds,
      ptoSeconds: r.ptoSeconds,
      sickSeconds: r.sickSeconds,
      unpaidSeconds: r.unpaidSeconds,
      grossEstimateMinor: r.grossEstimateMinor,
      cardTipsMinor: r.cardTipsMinor,
      cashTipsMinor: r.cashTipsMinor,
    }));
  }

  async function latestImport(tx: Tx, run: RunRow) {
    const [imp] = await tx
      .select()
      .from(payRunImports)
      .where(eq(payRunImports.payRunId, run.id))
      .orderBy(desc(payRunImports.createdAt))
      .limit(1);
    if (!imp) return null;
    const results = await tx.select().from(payRunResults).where(eq(payRunResults.importId, imp.id));
    return { imp, results };
  }

  /** Where a person with no hours, leave or tips in the period is posted: the head office, else the first venue. */
  async function fallbackPlace(tx: Tx, businessId: string) {
    const places = await tx
      .select()
      .from(locations)
      .where(eq(locations.businessId, businessId))
      .orderBy(asc(locations.name));
    const place = places.find((p) => p.kind === 'head_office') ?? places[0];
    if (!place) throw conflict('The business has no location', 'NO_LOCATION');
    return place;
  }

  /**
   * The provider's numbers spread over the locations each person worked at (by hours and leave; tips by the card
   * tips sent from each), one posting per location. Net is what is left at each location, so every location's part
   * adds up and the parts add up to the whole.
   */
  async function postingsOf(
    tx: Tx,
    run: RunRow,
    lines: PayRunLine[],
    results: ResultRow[],
    taxesRemitted: boolean,
  ) {
    const byPlace = new Map<string, { locationName: string; parts: PayrollAmounts[] }>();
    const add = (locationId: string, locationName: string, a: PayrollAmounts) => {
      const p = byPlace.get(locationId) ?? { locationName, parts: [] };
      p.parts.push(a);
      byPlace.set(locationId, p);
    };
    for (const r of results) {
      const mine = lines.filter((l) => l.membershipId === r.membershipId);
      if (mine.length === 0) {
        const place = await fallbackPlace(tx, run.businessId);
        add(place.id, place.name, amountsOf(r));
        continue;
      }
      const hours = mine.map(
        (l) =>
          l.regularSeconds + l.overtimeSeconds + l.ptoSeconds + l.sickSeconds + l.unpaidSeconds,
      );
      const weights = hours.some((h) => h > 0) ? hours : mine.map(() => 1);
      const tipWeights = mine.some((l) => l.cardTipsMinor > 0)
        ? mine.map((l) => l.cardTipsMinor)
        : weights;
      const split = (minor: number, w: number[]) =>
        allocate(money(minor), w).map((m) => m.amountMinor);
      const parts = Object.fromEntries(
        AMOUNT_KEYS.filter((k) => k !== 'netMinor').map((k) => [
          k,
          split(r[k], k === 'tipsMinor' ? tipWeights : weights),
        ]),
      ) as Record<Exclude<(typeof AMOUNT_KEYS)[number], 'netMinor'>, number[]>;
      mine.forEach((l, i) => {
        const a = {
          grossMinor: parts.grossMinor[i]!,
          tipsMinor: parts.tipsMinor[i]!,
          employeeTaxesMinor: parts.employeeTaxesMinor[i]!,
          deductionsMinor: parts.deductionsMinor[i]!,
          employerTaxesMinor: parts.employerTaxesMinor[i]!,
          employerBenefitsMinor: parts.employerBenefitsMinor[i]!,
          netMinor: 0,
        };
        a.netMinor = a.grossMinor + a.tipsMinor - a.employeeTaxesMinor - a.deductionsMinor;
        add(l.locationId, l.locationName, a);
      });
    }
    return [...byPlace.entries()]
      .map(([locationId, p]) => {
        const amounts = sumPayroll(p.parts);
        return {
          locationId,
          locationName: p.locationName,
          amounts,
          bankMinor: payrollBankMinor(amounts, taxesRemitted),
        };
      })
      .sort((a, b) => a.locationName.localeCompare(b.locationName));
  }

  /**
   * The bank statement that already shows this run's money leaving the bank (one of its 1100 lines is matched on it),
   * else null. A run whose wages are matched as paid is not reversed: the people were paid.
   */
  async function paidOnStatement(tx: Tx, run: RunRow): Promise<string | null> {
    const [hit] = await tx
      .select({ day: bankStatements.statementDate })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .innerJoin(bankStatementLines, eq(bankStatementLines.lineId, journalLines.id))
      .innerJoin(bankStatements, eq(bankStatements.id, bankStatementLines.statementId))
      .where(
        and(
          eq(journalEntries.businessId, run.businessId),
          eq(journalEntries.sourceType, 'pay_run'),
          like(journalEntries.sourceId, `${run.id}:%`),
          isNull(journalEntries.reversesEntryId),
          eq(accounts.code, '1100'),
        ),
      )
      .orderBy(asc(bankStatements.statementDate))
      .limit(1);
    return hit?.day ?? null;
  }

  const paidMessage = (statementDate: string) =>
    `The wages of this pay run are matched as paid on the bank statement of ${statementDate}, so it cannot be ` +
    'reversed: the people have been paid. If that match was a mistake, take the statement back on Finance > Bank > ' +
    'Match and reverse again. Otherwise correct the pay with your payroll provider (an off-cycle run) and record the ' +
    'difference as a manual journal entry.';

  async function reversedRunsOf(tx: Tx, period: PeriodRow): Promise<PayRun['reversedRuns']> {
    const runs = await tx
      .select()
      .from(payRuns)
      .where(and(eq(payRuns.payPeriodId, period.id), eq(payRuns.status, 'reversed')))
      .orderBy(desc(payRuns.reversedAt));
    const out: PayRun['reversedRuns'] = [];
    for (const r of runs) {
      const entries = await tx
        .select({
          id: journalEntries.id,
          no: journalEntries.entryNo,
          reverses: journalEntries.reversesEntryId,
        })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.businessId, r.businessId),
            eq(journalEntries.sourceType, 'pay_run'),
            like(journalEntries.sourceId, `${r.id}:%`),
          ),
        )
        .orderBy(asc(journalEntries.id));
      out.push({
        id: r.id,
        postedByName: r.postedByName,
        postedAt: iso(r.postedAt),
        reversedByName: r.reversedByName ?? '',
        reversedAt: r.reversedAt!.toISOString(),
        reason: r.reversalReason ?? '',
        reversalDate: r.reversalDate!,
        entries: entries
          .filter((e) => e.reverses === null)
          .map((e) => {
            const back = entries.find((x) => x.reverses === e.id);
            return {
              entryId: e.id,
              entryNo: e.no,
              reversalEntryId: back?.id ?? null,
              reversalEntryNo: back?.no ?? null,
            };
          }),
      });
    }
    return out;
  }

  async function view(
    tx: Tx,
    c: AccessClaims,
    period: PeriodRow,
    run: RunRow | null,
  ): Promise<PayRun> {
    const blockers: string[] = [];
    if (period.status === 'open')
      blockers.push('Approve every timesheet and lock the period for payroll first.');
    const lines = run
      ? await storedLines(tx, run)
      : period.status === 'open'
        ? []
        : await liveLines(tx, period);
    const latest = run ? await latestImport(tx, run) : null;
    const results = latest?.results ?? [];
    const remitted = latest?.imp.taxesRemittedByProvider ?? true;
    const ids = [
      ...new Set([...lines.map((l) => l.membershipId), ...results.map((r) => r.membershipId)]),
    ];
    const names = ids.length
      ? await tx
          .select({ id: memberships.id, name: users.displayName })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(inArray(memberships.id, ids))
      : [];
    const nameBy = new Map(names.map((n) => [n.id, n.name]));
    const people = ids
      .map((id) => {
        const mine = lines.filter((l) => l.membershipId === id);
        const sum = (f: (l: PayRunLine) => number) => mine.reduce((n, l) => n + f(l), 0);
        const estimate = mine.some((l) => l.grossEstimateMinor === null)
          ? null
          : sum((l) => l.grossEstimateMinor ?? 0);
        const r = results.find((x) => x.membershipId === id);
        return {
          membershipId: id,
          name: nameBy.get(id) ?? mine[0]?.name ?? 'Someone',
          regularSeconds: sum((l) => l.regularSeconds),
          overtimeSeconds: sum((l) => l.overtimeSeconds),
          leaveSeconds: sum((l) => l.ptoSeconds + l.sickSeconds + l.unpaidSeconds),
          grossEstimateMinor: mine.length ? estimate : null,
          cardTipsMinor: sum((l) => l.cardTipsMinor),
          cashTipsMinor: sum((l) => l.cashTipsMinor),
          result: r ? amountsOf(r) : null,
          differenceMinor: r && estimate !== null && mine.length ? r.grossMinor - estimate : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const total = results.length ? sumPayroll(results.map(amountsOf)) : null;
    let postings: PayRun['postings'] = [];
    if (run && results.length) {
      const entries = await tx
        .select({
          id: journalEntries.id,
          sourceId: journalEntries.sourceId,
          no: journalEntries.entryNo,
        })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.businessId, run.businessId),
            eq(journalEntries.sourceType, 'pay_run'),
            like(journalEntries.sourceId, `${run.id}:%`),
            isNull(journalEntries.reversesEntryId),
          ),
        );
      postings = (await postingsOf(tx, run, lines, results, remitted)).map((p) => {
        const e = entries.find((x) => x.sourceId === `${run.id}:${p.locationId}`);
        return { ...p, entryId: e?.id ?? null, entryNo: e?.no ?? null };
      });
    }
    return {
      businessId: period.businessId,
      period: {
        id: period.id,
        startsOn: period.startsOn,
        endsOn: period.endsOn,
        payDate: period.payDate,
        status: period.status as PayRun['period']['status'],
      },
      run: run
        ? {
            id: run.id,
            status: run.status as PayRunStatus,
            exportedByName: run.exportedByName,
            exportedAt: run.exportedAt.toISOString(),
            importedByName: latest?.imp.importedByName ?? null,
            importedAt: iso(latest?.imp.createdAt ?? null),
            importFileName: latest?.imp.fileName ?? null,
            taxesRemittedByProvider: latest ? latest.imp.taxesRemittedByProvider : null,
            postedByName: run.postedByName,
            postedAt: iso(run.postedAt),
          }
        : null,
      people,
      lines,
      totals: {
        grossEstimateMinor: people.reduce((n, p) => n + (p.grossEstimateMinor ?? 0), 0),
        cardTipsMinor: people.reduce((n, p) => n + p.cardTipsMinor, 0),
        result: total,
        bankMinor: total ? payrollBankMinor(total, remitted) : null,
      },
      postings,
      exports: PAYROLL_EXPORTS.map((e) => ({ ...e })),
      blockers,
      reversal: {
        allowed: mayReverse(c, period.businessId),
        blocker:
          run?.status === 'posted'
            ? await paidOnStatement(tx, run).then((d) => (d ? paidMessage(d) : null))
            : null,
      },
      reversedRuns: await reversedRunsOf(tx, period),
    };
  }

  app.get(
    '/businesses/:businessId/payroll',
    {
      preHandler: payroll,
      config: { feature: 'payroll' },
      schema: {
        tags: ['staff'],
        summary: 'Pay periods with where their payroll is (sent, imported, posted)',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        response: { 200: payrollPeriodsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        assertBusinessWide(req.user, req.params.businessId);
        await assertBusinessExists(tx, req.params.businessId);
        const rows = await tx
          .select({ p: payPeriods, runStatus: payRuns.status })
          .from(payPeriods)
          .leftJoin(
            payRuns,
            and(eq(payRuns.payPeriodId, payPeriods.id), ne(payRuns.status, 'reversed')),
          )
          .where(eq(payPeriods.businessId, req.params.businessId))
          .orderBy(desc(payPeriods.startsOn));
        const reversed = new Set(
          (
            await tx
              .select({ id: payRuns.payPeriodId })
              .from(payRuns)
              .where(
                and(eq(payRuns.businessId, req.params.businessId), eq(payRuns.status, 'reversed')),
              )
          ).map((r) => r.id),
        );
        return {
          businessId: req.params.businessId,
          periods: rows.map(({ p, runStatus }) => ({
            id: p.id,
            startsOn: p.startsOn,
            endsOn: p.endsOn,
            payDate: p.payDate,
            status: p.status as PayRun['period']['status'],
            // A reversed run shows until the corrected one is made, while the timesheets are open again.
            runStatus:
              (runStatus as PayRunStatus | null) ??
              (p.status === 'open' && reversed.has(p.id) ? 'reversed' : null),
          })),
        };
      }),
  );

  app.get(
    '/pay-periods/:id/pay-run',
    {
      preHandler: payroll,
      config: { feature: 'payroll' },
      schema: {
        tags: ['staff'],
        summary:
          "A pay period's payroll: what Tably sends, the provider's results, and what posting writes",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: payRunSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { period, run } = await periodFor(tx, req.user, req.params.id);
        return view(tx, req.user, period, run);
      }),
  );

  app.get(
    '/pay-periods/:id/payroll-export',
    {
      preHandler: payroll,
      config: { feature: 'payroll' },
      schema: {
        tags: ['staff'],
        summary:
          "The file for the payroll provider: plain CSV columns, or Gusto's (409 NEEDS_TEMPLATE until its template is in)",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        querystring: z.object({ format: z.enum(PAYROLL_EXPORT_KEYS).default('csv') }),
        response: { 200: payrollExportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const format = PAYROLL_EXPORTS.find((e) => e.key === req.query.format)!;
        if (!format.enabled)
          throw conflict(
            `The ${format.label} needs the provider's template before Tably can write it: use the plain CSV for now.`,
            'NEEDS_TEMPLATE',
          );
        const { period, run } = await periodFor(tx, req.user, req.params.id);
        if (period.status === 'open')
          throw conflict('Lock the pay period for payroll first', 'PERIOD_NOT_APPROVED');
        const lines = run ? await storedLines(tx, run) : await liveLines(tx, period);
        return {
          fileName: `payroll-${period.startsOn}-to-${period.endsOn}.csv`,
          columns: [...PLAIN_PAYROLL_COLUMNS],
          rows: plainPayrollRows(lines),
        };
      }),
  );

  app.post(
    '/pay-periods/:id/pay-run',
    {
      preHandler: payroll,
      config: { feature: 'payroll' },
      schema: {
        tags: ['staff'],
        summary: 'Mark the payroll as sent to the provider: what was sent is kept as the pay run',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 201: payRunSchema, ...errors },
      },
    },
    async (req, reply) =>
      withTenant(db, req.user.org, async (tx) => {
        const { period, run } = await periodFor(tx, req.user, req.params.id);
        if (run) throw conflict('This period was already sent to payroll', 'RUN_EXISTS');
        if (period.status !== 'approved')
          throw conflict('Lock the pay period for payroll first', 'PERIOD_NOT_APPROVED');
        const lines = await liveLines(tx, period);
        let made: RunRow;
        try {
          [made] = (await tx
            .insert(payRuns)
            .values({
              orgId: req.user.org,
              businessId: period.businessId,
              payPeriodId: period.id,
              exportedByName: await nameOf(tx, req.user.sub),
            })
            .returning()) as [RunRow];
        } catch (error) {
          if (isUniqueViolation(error))
            throw conflict('This period was already sent to payroll', 'RUN_EXISTS');
          throw error;
        }
        if (lines.length)
          await tx
            .insert(payRunLines)
            .values(lines.map((l) => ({ ...l, orgId: req.user.org, payRunId: made.id })));
        const [updated] = await tx
          .update(payPeriods)
          .set({ status: 'exported' })
          .where(eq(payPeriods.id, period.id))
          .returning();
        reply.code(201);
        return view(tx, req.user, updated!, made);
      }),
  );

  app.post(
    '/pay-runs/:id/results',
    {
      preHandler: payroll,
      // No plan check: a run already made can always be finished or reversed (phase 7 plan, slice 1).
      schema: {
        tags: ['staff'],
        summary:
          "Import the provider's results (per person: gross, tips, taxes, deductions, net, employer costs); the latest import counts",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: payrollImportInputSchema,
        response: { 200: payRunSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { run, period } = await runFor(tx, req.user, req.params.id);
        if (run.status === 'reversed') throw reversedRun();
        if (run.status === 'posted')
          throw conflict('The pay run is in the books: it cannot change', 'PAY_RUN_POSTED');
        const body = req.body;
        const ids = body.results.map((r) => r.membershipId);
        if (new Set(ids).size !== ids.length)
          throw new AppError(400, 'DUPLICATE_PERSON', 'Someone appears twice in the results');
        const people = await tx
          .select({
            id: memberships.id,
            name: users.displayName,
            businessId: memberships.businessId,
          })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(inArray(memberships.id, ids));
        const nameBy = new Map(people.map((p) => [p.id, p.name]));
        const lines = await storedLines(tx, run);
        for (const r of body.results) {
          const person = people.find((p) => p.id === r.membershipId);
          if (!person || (person.businessId && person.businessId !== run.businessId))
            throw new AppError(
              400,
              'UNKNOWN_PERSON',
              'Someone in the results is not staff of this business',
            );
          const problem = payrollAmountsProblem(r);
          if (problem)
            throw new AppError(
              400,
              'RESULTS_DONT_ADD_UP',
              `${nameBy.get(r.membershipId)}: ${problem}`,
            );
          const sent = lines
            .filter((l) => l.membershipId === r.membershipId)
            .reduce((n, l) => n + l.cardTipsMinor, 0);
          if (r.tipsMinor > sent)
            throw new AppError(
              409,
              'TIPS_MORE_THAN_SENT',
              `${nameBy.get(r.membershipId)}: the results pay ${r.tipsMinor} cents of tips, more than the ${sent} Tably sent`,
            );
        }
        const [imp] = (await tx
          .insert(payRunImports)
          .values({
            orgId: req.user.org,
            payRunId: run.id,
            fileName: body.fileName ?? null,
            taxesRemittedByProvider: body.taxesRemittedByProvider,
            importedByName: await nameOf(tx, req.user.sub),
          })
          .returning()) as [ImportRow];
        await tx
          .insert(payRunResults)
          .values(body.results.map((r) => ({ ...r, orgId: req.user.org, importId: imp.id })));
        const [updated] =
          run.status === 'exported'
            ? await tx
                .update(payRuns)
                .set({ status: 'imported' })
                .where(eq(payRuns.id, run.id))
                .returning()
            : [run];
        return view(tx, req.user, period, updated!);
      }),
  );

  app.post(
    '/pay-runs/:id/post',
    {
      preHandler: payroll,
      // No plan check: a run already made can always be finished or reversed (phase 7 plan, slice 1).
      schema: {
        tags: ['staff'],
        summary:
          "Post the provider's results to the books on the pay date, one entry per location; card tips paid close 2200",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: payRunSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { run, period } = await runFor(tx, req.user, req.params.id);
        if (run.status === 'reversed') throw reversedRun();
        if (run.status === 'posted')
          throw conflict('The pay run is already in the books', 'PAY_RUN_POSTED');
        const latest = await latestImport(tx, run);
        if (!latest || run.status !== 'imported')
          throw conflict("Import the provider's results first", 'NO_RESULTS');
        const [biz] = await tx.select().from(businesses).where(eq(businesses.id, run.businessId));
        const lines = await storedLines(tx, run);
        const remitted = latest.imp.taxesRemittedByProvider;
        const postings = await postingsOf(tx, run, lines, latest.results, remitted);
        const account = await ledger.accountsByCode(tx, run.businessId);
        const byName = await nameOf(tx, req.user.sub);
        for (const p of postings) {
          const draft = payrollEntry({
            orgId: req.user.org,
            businessId: run.businessId,
            locationId: p.locationId,
            locationName: p.locationName,
            payRunId: run.id,
            periodLabel: periodLabel(period),
            payDate: period.payDate,
            currency: (biz?.currency ?? 'USD') as CurrencyCode,
            amounts: p.amounts,
            taxesRemittedByProvider: remitted,
            accounts: {
              wages: account('7000'),
              employerTaxes: account('7010'),
              benefits: account('7020'),
              tips: account('2200'),
              bank: account('1100'),
              taxesPayable: account('2410'),
              deductionsPayable: account('2420'),
            },
          });
          if (draft) await ledger.postInTx(tx, draft);
        }
        // Card tips paid through payroll, per person and location: what 2200 owes them goes down by it.
        for (const r of latest.results) {
          if (r.tipsMinor <= 0) continue;
          const mine = lines.filter(
            (l) => l.membershipId === r.membershipId && l.cardTipsMinor > 0,
          );
          const shares = allocate(
            money(r.tipsMinor),
            mine.map((l) => l.cardTipsMinor),
          );
          for (const [i, l] of mine.entries()) {
            const amount = shares[i]!.amountMinor;
            if (amount <= 0) continue;
            await tx.insert(tipPayouts).values({
              orgId: req.user.org,
              businessId: run.businessId,
              entryDate: period.payDate,
              reference: `Payroll ${periodLabel(period)}`,
              byName,
              locationId: l.locationId,
              membershipId: l.membershipId,
              staffName: l.name,
              method: 'payroll',
              amountMinor: amount,
              payRunId: run.id,
            });
          }
        }
        const [updated] = await tx
          .update(payRuns)
          .set({ status: 'posted', postedByName: byName, postedAt: new Date() })
          .where(eq(payRuns.id, run.id))
          .returning();
        const [p2] = await tx
          .update(payPeriods)
          .set({ status: 'posted' })
          .where(eq(payPeriods.id, period.id))
          .returning();
        return view(tx, req.user, p2!, updated!);
      }),
  );
  app.post(
    '/pay-runs/:id/reverse',
    {
      preHandler: payroll,
      // No plan check: a run already made can always be finished or reversed (phase 7 plan, slice 1).
      schema: {
        tags: ['staff'],
        summary:
          'Reverse a posted pay run (owner or Payroll admin, with a reason): opposite entries linked to the originals, the tips owed again and the timesheets open for a corrected run',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: reversePayRunSchema,
        response: { 200: payRunSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { run, period } = await runFor(tx, req.user, req.params.id);
        if (!mayReverse(req.user, run.businessId))
          throw forbidden(
            'Only the owner or a Payroll admin may reverse a pay run',
            'OWNER_OR_PAYROLL_ADMIN',
          );
        if (run.status === 'reversed')
          throw conflict('This pay run is already reversed', 'ALREADY_REVERSED');
        if (run.status !== 'posted')
          throw conflict(
            'Only a posted pay run is reversed: this one is not in the books yet, so import corrected results instead',
            'NOT_POSTED',
          );
        await assertNotRepaidFrom(tx, run.id);
        const paidOn = await paidOnStatement(tx, run);
        if (paidOn) throw conflict(paidMessage(paidOn), 'WAGES_ALREADY_PAID');
        const entryDate = req.body.entryDate ?? period.payDate;
        if (entryDate < period.payDate)
          throw new AppError(
            400,
            'BEFORE_PAY_DATE',
            `A reversal is dated on or after the pay date (${period.payDate})`,
          );
        const reason = req.body.reason;
        const byName = await nameOf(tx, req.user.sub);
        // Each location's entry gets its opposite, linked to it (reverses_entry_id). A day in a locked month is
        // refused (409 PERIOD_LOCKED): a person chose the date, so it never moves on its own.
        const originals = await tx
          .select({ sourceId: journalEntries.sourceId, description: journalEntries.description })
          .from(journalEntries)
          .where(
            and(
              eq(journalEntries.businessId, run.businessId),
              eq(journalEntries.sourceType, 'pay_run'),
              like(journalEntries.sourceId, `${run.id}:%`),
              isNull(journalEntries.reversesEntryId),
            ),
          )
          .orderBy(asc(journalEntries.id));
        for (const e of originals)
          await ledger.reverseSource(
            tx,
            run.businessId,
            { type: 'pay_run', id: e.sourceId! },
            entryDate,
            `Reversal of ${e.description}: ${reason}`,
          );
        // The card tips it paid are owed again (the reversal gives 2200 back), so the corrected run pays them once.
        await tx
          .update(tipPayouts)
          .set({
            undoneAt: new Date(),
            undoneByName: byName,
            undoneReason: `Pay run reversed: ${reason}`,
          })
          .where(and(eq(tipPayouts.payRunId, run.id), isNull(tipPayouts.undoneAt)));
        await tx
          .update(payRuns)
          .set({
            status: 'reversed',
            reversedByName: byName,
            reversedAt: new Date(),
            reversalReason: reason,
            reversalDate: entryDate,
          })
          .where(eq(payRuns.id, run.id));
        // The timesheets open again for corrections; approving and locking the period starts the corrected run.
        const [reopened] = await tx
          .update(payPeriods)
          .set({ status: 'open', approvedAt: null, approvedByName: null })
          .where(eq(payPeriods.id, period.id))
          .returning();
        return view(tx, req.user, reopened!, null);
      }),
  );
};
