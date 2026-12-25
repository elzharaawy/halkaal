import { schema } from '@tably/db/pg';
import {
  createDiscountSchema,
  discountLimitSchema,
  discountListSchema,
  discountSchema,
  errorResponseSchema,
  updateDiscountSchema,
  uuidSchema,
  type Discount,
  type DiscountLimit,
  type PosDiscounts,
} from '@tably/domain';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';

const { businesses, discounts } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const params = z.object({ businessId: uuidSchema });

const dto = (d: typeof discounts.$inferSelect): Discount => ({
  id: d.id,
  name: d.name,
  kind: d.kind,
  value: d.value,
  includesAlcohol: d.includesAlcohol,
  isActive: d.isActive,
});

async function load(tx: Tx, businessId: string) {
  const [biz] = await tx
    .select({ ppm: businesses.discountStaffPpm, maxMinor: businesses.discountStaffMaxMinor })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  if (!biz) throw notFound('Business not found');
  const rows = await tx
    .select()
    .from(discounts)
    .where(eq(discounts.businessId, businessId))
    .orderBy(asc(discounts.createdAt), asc(discounts.id));
  return { discounts: rows.map(dto), limit: biz satisfies DiscountLimit };
}

/** What the till may give, with the menu: the list as it is now and the staff limit. */
export async function posDiscounts(tx: Tx, businessId: string): Promise<PosDiscounts> {
  const { discounts: all, limit } = await load(tx, businessId);
  return { list: all.filter((d) => d.isActive).map(({ isActive: _a, ...d }) => d), limit };
}

const duplicate = (e: unknown) =>
  isUniqueViolation(e) ? conflict('Another discount already has that name', 'DUPLICATE_NAME') : e;

/** The discounts staff can give, and how much without a manager (HQ > Menus > Discounts). */
export const discountRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('menu:manage');

  app.get(
    '/businesses/:businessId/discounts',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'The discounts staff can give, ended ones too, and the staff limit',
        security: bearer,
        params,
        response: { 200: discountListSchema, ...errors },
      },
    },
    async (req) => {
      assertBusinessWide(req.user, req.params.businessId);
      return withTenant(db, req.user.org, (tx) => load(tx, req.params.businessId));
    },
  );

  app.post(
    '/businesses/:businessId/discounts',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Add a discount to the list',
        security: bearer,
        params,
        body: createDiscountSchema,
        response: { 201: discountSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { businessId } = req.params;
      assertBusinessWide(req.user, businessId);
      try {
        const row = await withTenant(db, req.user.org, async (tx) => {
          await assertBusinessExists(tx, businessId);
          const [r] = await tx
            .insert(discounts)
            .values({ ...req.body, orgId: req.user.org, businessId })
            .returning();
          return r!;
        });
        return await reply.code(201).send(dto(row));
      } catch (e) {
        throw duplicate(e);
      }
    },
  );

  app.put(
    '/discounts/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Change or end a discount: bills it was already given on keep it as it was',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: updateDiscountSchema,
        response: { 200: discountSchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const [found] = await tx.select().from(discounts).where(eq(discounts.id, req.params.id));
          if (!found) throw notFound('Discount not found');
          assertBusinessWide(req.user, found.businessId);
          const [row] = await tx
            .update(discounts)
            .set(req.body)
            .where(eq(discounts.id, found.id))
            .returning();
          return dto(row!);
        });
      } catch (e) {
        throw duplicate(e);
      }
    },
  );

  app.put(
    '/businesses/:businessId/discount-limit',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'What staff may take off a bill without a manager: a share, and at most an amount',
        security: bearer,
        params,
        body: discountLimitSchema,
        response: { 200: discountLimitSchema, ...errors },
      },
    },
    async (req) => {
      const { businessId } = req.params;
      assertBusinessWide(req.user, businessId);
      return withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .update(businesses)
          .set({ discountStaffPpm: req.body.ppm, discountStaffMaxMinor: req.body.maxMinor })
          .where(eq(businesses.id, businessId))
          .returning({
            ppm: businesses.discountStaffPpm,
            maxMinor: businesses.discountStaffMaxMinor,
          });
        if (!row) throw notFound('Business not found');
        return row;
      });
    },
  );
};
