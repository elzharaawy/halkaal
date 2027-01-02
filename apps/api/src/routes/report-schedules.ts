import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  nextRun,
  reportIsConsolidated,
  reportHeaderSchema,
  reportPermission,
  reportScheduleInputSchema,
  reportScheduleSchema,
  reportSchedulesSchema,
  uuidSchema,
  type ReportKey,
  type ReportSchedule,
  type ReportScheduleInput,
} from '@tably/domain';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertBusinessWide, assertLocationAccess } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { loadReportHeader } from '../reports/header';
import { scheduleClock, type ScheduleRow } from '../reports/schedules';

const { businesses, locations, memberships, reportSchedules, roles, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const idParam = z.object({ id: uuidSchema });

/** May this person see the report themselves? Nobody can schedule what they cannot open. */
function maySee(c: AccessClaims, s: { reportKey: ReportKey; businessId: string }): boolean {
  if (!c.perms.includes(reportPermission(s.reportKey))) return false;
  if (reportPermission(s.reportKey) !== 'finance:view') return true;
  return c.lid === null && (c.bid === null || c.bid === s.businessId);
}

/**
 * Scheduled reports (phase 5 slice 8). Anyone with a report may schedule it, for themselves or for other members of
 * the business; what each of them receives is decided by their own role when it is sent (decision 8).
 */
export const reportScheduleRoutes: FastifyPluginAsyncZod<{
  db: Db;
  emailConfigured: boolean;
}> = async (app, { db, emailConfigured }) => {
  const signedIn = app.requireUser;

  /** Members of the business (or of the whole organisation) who can receive e-mail. */
  const peopleOf = (tx: Tx, businessId: string, only?: string[]) =>
    tx
      .select({ membershipId: memberships.id, name: users.displayName, roleName: roles.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .leftJoin(locations, eq(locations.id, memberships.locationId))
      .where(
        and2(
          eq(memberships.isActive, true),
          eq(users.isActive, true),
          isNotNull(users.email),
          or(
            and(sql`${memberships.businessId} is null`, sql`${memberships.locationId} is null`),
            eq(memberships.businessId, businessId),
            eq(locations.businessId, businessId),
          ),
          only ? inArray(memberships.id, only) : undefined,
        ),
      )
      .orderBy(asc(users.displayName));

  async function requireBusiness(tx: Tx, c: AccessClaims, businessId: string) {
    const [biz] = await tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!biz) throw notFound('Business not found');
    if (c.bid && c.bid !== businessId)
      throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    if (c.lid) {
      const [loc] = await tx
        .select({ businessId: locations.businessId })
        .from(locations)
        .where(eq(locations.id, c.lid));
      if (loc?.businessId !== businessId)
        throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    }
  }

  const canEdit = (c: AccessClaims, s: ScheduleRow) =>
    s.createdByMembershipId === c.mid || c.lid === null;

  async function toDto(tx: Tx, c: AccessClaims, s: ScheduleRow): Promise<ReportSchedule> {
    const names = await tx
      .select({ membershipId: memberships.id, name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(inArray(memberships.id, s.membershipIds))
      .orderBy(asc(users.displayName));
    const { name } = await scheduleClock(tx, s);
    return {
      id: s.id,
      reportKey: s.reportKey as ReportKey,
      locationId: s.locationId,
      locationName: name,
      cadence: s.cadence as ReportSchedule['cadence'],
      weekday: s.weekday,
      minuteOfDay: s.minuteOfDay,
      covers: s.covers as ReportSchedule['covers'],
      format: s.format as ReportSchedule['format'],
      recipients: names,
      createdByName: s.createdByName,
      nextRunAt: s.nextRunAt.toISOString(),
      lastSentAt: s.lastSentAt?.toISOString() ?? null,
      lastProblem: s.lastProblem,
      canEdit: canEdit(c, s),
    };
  }

  /** What a schedule stores, once the person may see it and everyone on it belongs to the business. */
  async function checked(tx: Tx, c: AccessClaims, businessId: string, body: ReportScheduleInput) {
    const locationId = reportIsConsolidated(body.reportKey) ? null : body.locationId;
    if (!maySee(c, { reportKey: body.reportKey, businessId }))
      throw forbidden('You cannot see that report yourself', 'MISSING_PERMISSION');
    if (locationId) {
      const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
      if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
      assertLocationAccess(c, loc);
    }
    const ids = [...new Set(body.membershipIds)];
    if ((await peopleOf(tx, businessId, ids)).length !== ids.length)
      throw new AppError(
        400,
        'BAD_RECIPIENT',
        'Reports go only to active members of the business with an e-mail address',
      );
    const weekday = body.cadence === 'weekly' ? body.weekday : null;
    const { timezone } = await scheduleClock(tx, { businessId, locationId });
    return {
      reportKey: body.reportKey,
      locationId,
      cadence: body.cadence,
      weekday,
      minuteOfDay: body.minuteOfDay,
      covers: body.covers,
      format: body.format,
      membershipIds: ids,
      nextRunAt: nextRun({ ...body, weekday }, timezone, new Date()),
    };
  }

  async function load(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx.select().from(reportSchedules).where(eq(reportSchedules.id, id));
    if (!row) throw notFound('Schedule not found');
    await requireBusiness(tx, c, row.businessId);
    if (!canEdit(c, row)) throw forbidden('Someone else made this schedule', 'NOT_YOURS');
    if (c.lid === null) assertBusinessWide(c, row.businessId);
    return row;
  }

  app.get(
    '/businesses/:businessId/report-schedules',
    {
      preHandler: signedIn,
      schema: {
        tags: ['reports'],
        summary: 'Scheduled reports you may see, and who can receive one',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        response: { 200: reportSchedulesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, req.user, businessId);
        const rows = (
          await tx
            .select()
            .from(reportSchedules)
            .where(eq(reportSchedules.businessId, businessId))
            .orderBy(asc(reportSchedules.nextRunAt))
        ).filter(
          (s) =>
            maySee(req.user, { reportKey: s.reportKey as ReportKey, businessId }) &&
            (req.user.lid === null ||
              s.locationId === req.user.lid ||
              s.createdByMembershipId === req.user.mid ||
              s.membershipIds.includes(req.user.mid)),
        );
        const schedules: ReportSchedule[] = [];
        for (const s of rows) schedules.push(await toDto(tx, req.user, s));
        const all = await peopleOf(tx, businessId);
        // Someone tied to one location only sees themselves: the list is not a directory.
        const people = req.user.lid ? all.filter((p) => p.membershipId === req.user.mid) : all;
        return { schedules, people, emailConfigured };
      }),
  );

  app.get(
    '/businesses/:businessId/report-header',
    {
      preHandler: signedIn,
      schema: {
        tags: ['reports'],
        summary: "What stands above a report's Excel and PDF files: names, time zone and logo",
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: z.object({ locationId: uuidSchema.optional() }),
        response: { 200: reportHeaderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const locationId = req.query.locationId ?? null;
        await requireBusiness(tx, req.user, businessId);
        if (locationId) {
          const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
          if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
          assertLocationAccess(req.user, loc);
        }
        return loadReportHeader(tx, businessId, locationId);
      }),
  );

  app.post(
    '/businesses/:businessId/report-schedules',
    {
      preHandler: signedIn,
      schema: {
        tags: ['reports'],
        summary: 'Schedule a report by e-mail to members of the business',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        body: reportScheduleInputSchema,
        response: { 201: reportScheduleSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, req.user, businessId);
        const values = await checked(tx, req.user, businessId, req.body);
        const [row] = await tx
          .insert(reportSchedules)
          .values({
            ...values,
            orgId: req.user.org,
            businessId,
            createdByMembershipId: req.user.mid,
            createdByName: await nameOf(tx, req.user.sub),
          })
          .returning();
        return toDto(tx, req.user, row!);
      });
      return reply.code(201).send(out);
    },
  );

  app.put(
    '/report-schedules/:id',
    {
      preHandler: signedIn,
      schema: {
        tags: ['reports'],
        summary: 'Change a scheduled report',
        security: bearer,
        params: idParam,
        body: reportScheduleInputSchema,
        response: { 200: reportScheduleSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await load(tx, req.user, req.params.id);
        const values = await checked(tx, req.user, row.businessId, req.body);
        const [saved] = await tx
          .update(reportSchedules)
          .set({ ...values, lastProblem: null })
          .where(eq(reportSchedules.id, row.id))
          .returning();
        return toDto(tx, req.user, saved!);
      }),
  );

  app.delete(
    '/report-schedules/:id',
    {
      preHandler: signedIn,
      schema: {
        tags: ['reports'],
        summary: 'Stop a scheduled report',
        security: bearer,
        params: idParam,
        response: { 200: z.object({ id: uuidSchema }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await load(tx, req.user, req.params.id);
        await tx.delete(reportSchedules).where(eq(reportSchedules.id, row.id));
        return { id: row.id };
      }),
  );
};
