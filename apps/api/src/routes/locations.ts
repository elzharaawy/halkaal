import { schema } from '@tably/db/pg';
import {
  businessSchema,
  createLocationSchema,
  errorResponseSchema,
  locationSchema,
  updateBusinessSchema,
  updateLocationSchema,
  uuidSchema,
} from '@tably/domain';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  and2,
  assertBusinessWide,
  assertLocationAccess,
  conflict,
  isUniqueViolation,
  locationScope,
} from '../authz';
import { assertLocationRoom } from '../billing/plans';
import { withTenant, type Db } from '../db';
import { AppError, forbidden, notFound } from '../errors';

const { businesses, locations, taxCategories } = schema;
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

const locationColumns = {
  id: locations.id,
  businessId: locations.businessId,
  businessName: businesses.name,
  name: locations.name,
  addressLine1: locations.addressLine1,
  city: locations.city,
  postcode: locations.postcode,
  timezone: locations.timezone,
  dayRolloverHour: locations.dayRolloverHour,
  kind: locations.kind,
  protectWaiterBills: locations.protectWaiterBills,
  checkPayments: locations.checkPayments,
};

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const locationRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/businesses',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['locations'],
        summary: 'Businesses the signed-in user can see',
        security: bearer,
        response: { 200: z.object({ businesses: z.array(businessSchema) }), ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      const rows = await withTenant(db, c.org, (tx) =>
        tx
          .select({
            id: businesses.id,
            name: businesses.name,
            currency: businesses.currency,
            countryCode: businesses.countryCode,
            legalName: businesses.legalName,
            taxNumber: businesses.taxNumber,
            fiscalYearStartMonth: businesses.fiscalYearStartMonth,
            defaultTaxCategoryId: businesses.defaultTaxCategoryId,
          })
          .from(businesses)
          .orderBy(asc(businesses.name)),
      );
      return { businesses: rows.filter((b) => !c.bid || b.id === c.bid) };
    },
  );

  app.patch(
    '/businesses/:id',
    {
      preHandler: app.requirePermission('business:manage'),
      schema: {
        tags: ['locations'],
        summary:
          'Edit the business name, tax registration number and default tax rate (currency is fixed to USD)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: updateBusinessSchema,
        response: { 200: businessSchema, ...errors },
      },
    },
    async (req) => {
      assertBusinessWide(req.user, req.params.id);
      return withTenant(db, req.user.org, async (tx) => {
        const set = Object.fromEntries(Object.entries(req.body).filter(([, v]) => v !== undefined));
        const { defaultTaxCategoryId } = req.body;
        if (defaultTaxCategoryId) {
          // The business row first, like archiving a rate does: the default is always an active one.
          await tx
            .select({ id: businesses.id })
            .from(businesses)
            .where(eq(businesses.id, req.params.id))
            .for('update');
          const [rate] = await tx
            .select({ id: taxCategories.id })
            .from(taxCategories)
            .where(
              and(
                eq(taxCategories.id, defaultTaxCategoryId),
                eq(taxCategories.businessId, req.params.id),
                eq(taxCategories.isActive, true),
              ),
            );
          if (!rate)
            throw new AppError(
              400,
              'INVALID_REFERENCE',
              'The default tax rate must be one of the active rates of this business',
            );
        }
        if (Object.keys(set).length > 0)
          await tx.update(businesses).set(set).where(eq(businesses.id, req.params.id));
        const [row] = await tx
          .select({
            id: businesses.id,
            name: businesses.name,
            currency: businesses.currency,
            countryCode: businesses.countryCode,
            legalName: businesses.legalName,
            taxNumber: businesses.taxNumber,
            fiscalYearStartMonth: businesses.fiscalYearStartMonth,
            defaultTaxCategoryId: businesses.defaultTaxCategoryId,
          })
          .from(businesses)
          .where(eq(businesses.id, req.params.id));
        if (!row) throw notFound('Business not found');
        return row;
      });
    },
  );

  app.get(
    '/locations',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['locations'],
        summary: 'Locations the signed-in user can see',
        security: bearer,
        response: { 200: z.object({ locations: z.array(locationSchema) }), ...errors },
      },
    },
    async (req) => {
      const rows = await withTenant(db, req.user.org, (tx) =>
        tx
          .select(locationColumns)
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(and2(locationScope(req.user)))
          // Venues first: screens fall back to the first location, which should not be a head office.
          .orderBy(asc(businesses.name), desc(locations.kind), asc(locations.name)),
      );
      return { locations: rows };
    },
  );

  app.post(
    '/locations',
    {
      preHandler: app.requirePermission('location:manage'),
      schema: {
        tags: ['locations'],
        summary: 'Create a location',
        security: bearer,
        body: createLocationSchema,
        response: { 201: locationSchema, ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      const body = req.body;
      if (c.lid || (c.bid && c.bid !== body.businessId))
        throw forbidden('You cannot add locations to that business', 'OUT_OF_SCOPE');
      if (!validTimezone(body.timezone)) {
        return reply.code(400).send({
          error: { code: 'VALIDATION_ERROR', message: `Unknown time zone ${body.timezone}` },
        });
      }
      const created = await withTenant(db, c.org, async (tx) => {
        const [biz] = await tx
          .select({ id: businesses.id })
          .from(businesses)
          .where(eq(businesses.id, body.businessId));
        if (!biz) throw notFound('Business not found');
        if (body.kind !== 'head_office') await assertLocationRoom(tx, c.org);
        const [row] = await tx
          .insert(locations)
          .values({
            orgId: c.org,
            businessId: body.businessId,
            name: body.name,
            addressLine1: body.addressLine1 ?? null,
            city: body.city ?? null,
            postcode: body.postcode ?? null,
            timezone: body.timezone,
            dayRolloverHour: body.dayRolloverHour,
            kind: body.kind,
          })
          .returning({ id: locations.id })
          .catch((error: unknown) => {
            if (isUniqueViolation(error))
              throw conflict('This business already has a head office', 'HEAD_OFFICE_EXISTS');
            throw error;
          });
        const [loc] = await tx
          .select(locationColumns)
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, row!.id));
        return loc!;
      });
      return reply.code(201).send(created);
    },
  );

  app.patch(
    '/locations/:locationId',
    {
      preHandler: app.requirePermission('location:manage'),
      schema: {
        tags: ['locations'],
        summary: 'Update a location',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: updateLocationSchema,
        response: { 200: locationSchema, ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      const patch = req.body;
      if (patch.timezone && !validTimezone(patch.timezone)) {
        return reply.code(400).send({
          error: { code: 'VALIDATION_ERROR', message: `Unknown time zone ${patch.timezone}` },
        });
      }
      return withTenant(db, c.org, async (tx) => {
        const [existing] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!existing) throw notFound('Location not found');
        assertLocationAccess(c, existing);
        const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        if (Object.keys(set).length > 0)
          await tx.update(locations).set(set).where(eq(locations.id, existing.id));
        const [loc] = await tx
          .select(locationColumns)
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, existing.id));
        return loc!;
      });
    },
  );
};
