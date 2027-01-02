import { schema } from '@tably/db/pg';
import {
  CUSTOMERS_SHOWN,
  errorResponseSchema,
  inSegment,
  matchesCustomer,
  periodStart,
  segmentInputSchema,
  segmentQuerySchema,
  segmentSchema,
  segmentsSchema,
  uuidSchema,
  type SegmentRow,
} from '@tably/domain';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { businessDay } from '../customers/accounts';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { nameOf } from '../finance/bank';
import { visitsOf } from './customers';
import { placesOf } from './reports';

const { customers, customerSegments } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const idParam = z.object({ id: uuidSchema });
type SegmentDb = typeof customerSegments.$inferSelect;

/**
 * Customer segments: saved groups by visits, spending and last visit (`@tably/domain` `segments.ts`), to look at and to
 * export. Nothing is sent to anybody. Who is in one is worked out on every read, over the locations the reader may see,
 * like the customer list; saving one needs the whole business.
 */
export const customerSegmentRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('customers:manage');
  const canEdit = (c: AccessClaims, businessId: string) =>
    !c.lid && (!c.bid || c.bid === businessId);

  /** Who is in each segment now. */
  async function membersOf(
    tx: Tx,
    c: AccessClaims,
    businessId: string,
    segments: readonly SegmentDb[],
  ) {
    const places = await placesOf(tx, c, businessId, undefined);
    const today = await businessDay(tx, businessId);
    const people = await tx
      .select()
      .from(customers)
      .where(
        and(
          eq(customers.businessId, businessId),
          isNull(customers.erasedAt),
          isNull(customers.membershipId),
        ),
      )
      .orderBy(asc(customers.name), asc(customers.id));
    // One read of the bills per period, whatever the number of segments.
    const seen = new Map<number | null, Awaited<ReturnType<typeof visitsOf>>>();
    const out = new Map<string, SegmentRow[]>();
    for (const s of segments) {
      const { periodDays } = s.rules;
      if (!seen.has(periodDays))
        seen.set(
          periodDays,
          await visitsOf(tx, businessId, places, {
            from: periodDays ? periodStart(today, periodDays) : undefined,
          }),
        );
      const facts = seen.get(periodDays)!;
      out.set(
        s.id,
        people
          .map((p): SegmentRow => {
            const f = facts.get(p.id);
            return {
              id: p.id,
              name: p.name,
              isCompany: p.isCompany,
              phone: p.phone,
              email: p.email,
              since: p.consentOn,
              visits: f?.visits ?? 0,
              spentMinor: f?.spentMinor ?? 0,
              lastVisitOn: f?.lastVisitOn ?? null,
              offersOkOn: p.offersOkOn,
            };
          })
          .filter((r) => inSegment(s.rules, r, today)),
      );
    }
    return { today, rows: (id: string) => out.get(id) ?? [] };
  }

  const headOf = (s: SegmentDb, rows: readonly SegmentRow[]) => ({
    id: s.id,
    businessId: s.businessId,
    name: s.name,
    rules: s.rules,
    updatedByName: s.updatedByName,
    customers: rows.length,
    offersOk: rows.filter((r) => r.offersOkOn).length,
  });

  async function reach(tx: Tx, c: AccessClaims, id: string, change: boolean) {
    const [row] = await tx.select().from(customerSegments).where(eq(customerSegments.id, id));
    if (!row) throw notFound('Segment not found');
    if (change) assertBusinessWide(c, row.businessId);
    return row;
  }

  const saved = async <T>(work: Promise<T>) =>
    work.catch((e: unknown) => {
      if (isUniqueViolation(e)) throw conflict('A segment with that name exists', 'NAME_TAKEN');
      throw e;
    });

  app.get(
    '/businesses/:businessId/customer-segments',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'Saved customer segments, with how many are in each now and how many agreed to offers',
        security: bearer,
        params: businessParam,
        response: { 200: segmentsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await assertBusinessExists(tx, businessId);
        const segments = await tx
          .select()
          .from(customerSegments)
          .where(eq(customerSegments.businessId, businessId))
          .orderBy(asc(customerSegments.name));
        const { rows } = await membersOf(tx, req.user, businessId, segments);
        return {
          businessId,
          segments: segments.map((s) => headOf(s, rows(s.id))),
          canEdit: canEdit(req.user, businessId),
        };
      }),
  );

  app.post(
    '/businesses/:businessId/customer-segments',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Save a customer segment (needs access to the whole business)',
        security: bearer,
        params: businessParam,
        body: segmentInputSchema,
        response: { 201: z.object({ id: uuidSchema }), ...errors },
      },
    },
    async (req, reply) => {
      const out = await saved(
        withTenant(db, req.user.org, async (tx) => {
          const { businessId } = req.params;
          await assertBusinessExists(tx, businessId);
          assertBusinessWide(req.user, businessId);
          const [row] = await tx
            .insert(customerSegments)
            .values({
              orgId: req.user.org,
              businessId,
              ...req.body,
              updatedByName: await nameOf(tx, req.user.sub),
            })
            .returning({ id: customerSegments.id });
          return row!;
        }),
      );
      return reply.code(201).send(out);
    },
  );

  app.get(
    '/customer-segments/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Who is in a segment now, and who of them agreed to get offers',
        security: bearer,
        params: idParam,
        querystring: segmentQuerySchema,
        response: { 200: segmentSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const s = await reach(tx, req.user, req.params.id, false);
        const { today, rows } = await membersOf(tx, req.user, s.businessId, [s]);
        const members = rows(s.id);
        const found = members.filter(
          (r) => (!req.query.agreed || r.offersOkOn) && matchesCustomer(r, req.query.q ?? ''),
        );
        return {
          ...headOf(s, members),
          canEdit: canEdit(req.user, s.businessId),
          today,
          visits: members.reduce((n, r) => n + r.visits, 0),
          spentMinor: members.reduce((n, r) => n + r.spentMinor, 0),
          found: found.length,
          rows: req.query.all ? found : found.slice(0, CUSTOMERS_SHOWN),
        };
      }),
  );

  app.put(
    '/customer-segments/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Rename a segment or change its rules',
        security: bearer,
        params: idParam,
        body: segmentInputSchema,
        response: { 200: z.object({ id: uuidSchema }), ...errors },
      },
    },
    async (req) =>
      saved(
        withTenant(db, req.user.org, async (tx) => {
          const s = await reach(tx, req.user, req.params.id, true);
          await tx
            .update(customerSegments)
            .set({
              ...req.body,
              updatedByName: await nameOf(tx, req.user.sub),
              updatedAt: new Date(),
            })
            .where(eq(customerSegments.id, s.id));
          return { id: s.id };
        }),
      ),
  );

  app.delete(
    '/customer-segments/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Delete a segment; the customers in it stay',
        security: bearer,
        params: idParam,
        response: { 200: z.object({ id: uuidSchema }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const s = await reach(tx, req.user, req.params.id, true);
        await tx.delete(customerSegments).where(eq(customerSegments.id, s.id));
        return { id: s.id };
      }),
  );
};
