import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  PHOTO_CACHE,
  photoIdSchema,
  photoInputSchema,
  photoQuerySchema,
  RECEIPT_BODY_LIMIT,
  receiptSettingsInputSchema,
  receiptSettingsViewSchema,
  uuidSchema,
  type ReceiptSettingsView,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessWide, assertLocationAccess } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { dropPhoto, menuPhoto, receiptLogo, savePhoto } from '../photos';
import { DEVICE_TOKEN_HEADER } from '../plugins/auth';

const { businesses, locations, menuItems, photos } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const idParam = z.object({ id: uuidSchema });
const locationParam = z.object({ locationId: uuidSchema });
const upload = {
  bodyLimit: RECEIPT_BODY_LIMIT,
  // Decoding a picture is the most work one request can ask for.
  config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
};

/** Menu photos, the receipt logo and Settings > Receipts. */
export const photoRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  /** A tablet (its device token) or someone signed in to HQ. */
  const signedInOrDevice = async (req: FastifyRequest) =>
    req.headers[DEVICE_TOKEN_HEADER] ? app.requireDevice(req) : app.requireUser(req);

  app.get(
    '/photos/:id',
    {
      preHandler: signedInOrDevice,
      schema: {
        tags: ['menu'],
        summary:
          'A menu photo or the receipt logo (a changed photo has a new id: cache it for good)',
        security: bearer,
        params: idParam,
        querystring: photoQuerySchema,
        response: { 200: z.unknown(), ...errors },
      },
    },
    async (req, reply) => {
      const who = req.device ?? null;
      const photo = await withTenant(db, who?.orgId ?? req.user.org, async (tx) => {
        const [p] = await tx.select().from(photos).where(eq(photos.id, req.params.id));
        if (!p) throw notFound('No such photo');
        if (who) {
          if (who.businessId !== p.businessId) throw notFound('No such photo');
          return p;
        }
        const c = req.user;
        if (c.bid && c.bid !== p.businessId) throw notFound('No such photo');
        if (c.lid) {
          const [loc] = await tx
            .select({ businessId: locations.businessId })
            .from(locations)
            .where(eq(locations.id, c.lid));
          if (loc?.businessId !== p.businessId) throw notFound('No such photo');
        }
        return p;
      });
      return reply
        .type(photo.contentType)
        .header('cache-control', PHOTO_CACHE)
        .header('content-disposition', 'inline')
        .send(req.query.size === 'thumb' ? (photo.thumb ?? photo.full) : photo.full);
    },
  );

  // ─── menu photos ───────────────────────────────────────────────────────────

  /** Give an item another photo, or none; the old one goes. */
  async function changeItemPhoto(
    req: FastifyRequest,
    itemId: string,
    photo: Awaited<ReturnType<typeof menuPhoto>> | null,
  ) {
    return withTenant(db, req.user.org, async (tx) => {
      const item = await itemOf(tx, req, itemId, true);
      const photoId = photo ? await savePhoto(tx, item, photo) : null;
      await tx.update(menuItems).set({ photoId }).where(eq(menuItems.id, item.id));
      await dropPhoto(tx, item.photoId);
      return { photoId };
    });
  }

  async function itemOf(tx: Tx, req: FastifyRequest, id: string, lock = false) {
    const found = tx
      .select({
        id: menuItems.id,
        orgId: menuItems.orgId,
        businessId: menuItems.businessId,
        photoId: menuItems.photoId,
      })
      .from(menuItems)
      .where(eq(menuItems.id, id));
    const [item] = await (lock ? found.for('update') : found);
    if (!item) throw notFound('Item not found');
    assertBusinessWide(req.user, item.businessId);
    return item;
  }

  app.put(
    '/menu-items/:id/photo',
    {
      ...upload,
      preHandler: app.requirePermission('menu:manage'),
      schema: {
        tags: ['menu'],
        summary: "Set an item's photo (JPEG, PNG or WebP, at most 5 MB; kept resized)",
        security: bearer,
        params: idParam,
        body: photoInputSchema,
        response: { 200: photoIdSchema, ...errors },
      },
    },
    async (req) => {
      // Whose item it is comes first: a picture is not decoded for someone who may not set it.
      await withTenant(db, req.user.org, (tx) => itemOf(tx, req, req.params.id));
      return changeItemPhoto(req, req.params.id, await menuPhoto(req.body.photo));
    },
  );

  app.delete(
    '/menu-items/:id/photo',
    {
      preHandler: app.requirePermission('menu:manage'),
      schema: {
        tags: ['menu'],
        summary: "Remove an item's photo",
        security: bearer,
        params: idParam,
        response: { 200: photoIdSchema, ...errors },
      },
    },
    async (req) => changeItemPhoto(req, req.params.id, null),
  );

  // ─── Settings > Receipts ───────────────────────────────────────────────────

  /** The location and its business, for someone who manages the whole business. */
  async function placeOf(tx: Tx, req: FastifyRequest, locationId: string) {
    const [place] = await tx
      .select({ business: businesses, location: locations })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, locationId));
    if (!place) throw notFound('Location not found');
    assertLocationAccess(req.user, place.location);
    assertBusinessWide(req.user, place.business.id);
    return place;
  }

  async function settingsView(
    tx: Tx,
    req: FastifyRequest,
    locationId: string,
  ): Promise<ReceiptSettingsView> {
    const { business: b, location: l } = await placeOf(tx, req, locationId);
    return {
      businessId: b.id,
      businessName: b.name,
      legalName: b.legalName,
      taxNumber: b.taxNumber,
      locationId: l.id,
      locationName: l.name,
      timezone: l.timezone,
      addressLine1: l.addressLine1,
      city: l.city,
      postcode: l.postcode,
      footer: b.receiptFooter,
      showAddress: b.receiptShowAddress,
      showTaxNumber: b.receiptShowTaxNumber,
      logoPhotoId: b.receiptLogoId,
    };
  }

  const manage = app.requirePermission('business:manage');
  const settings = { tags: ['locations'], security: bearer, params: locationParam };
  const view = { 200: receiptSettingsViewSchema, ...errors };

  app.get(
    '/locations/:locationId/receipt-settings',
    {
      preHandler: manage,
      schema: { ...settings, summary: "What this location's receipts say", response: view },
    },
    async (req) =>
      withTenant(db, req.user.org, (tx) => settingsView(tx, req, req.params.locationId)),
  );

  app.put(
    '/locations/:locationId/receipt-settings',
    {
      preHandler: manage,
      schema: {
        ...settings,
        summary:
          "Receipts: footer, tax number and what is shown for the whole business, and this location's address",
        body: receiptSettingsInputSchema,
        response: view,
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { business, location } = await placeOf(tx, req, req.params.locationId);
        const b = req.body;
        await tx
          .update(businesses)
          .set({
            receiptFooter: b.footer,
            receiptShowAddress: b.showAddress,
            receiptShowTaxNumber: b.showTaxNumber,
            taxNumber: b.taxNumber || null,
          })
          .where(eq(businesses.id, business.id));
        await tx
          .update(locations)
          .set({
            addressLine1: b.addressLine1 || null,
            city: b.city || null,
            postcode: b.postcode || null,
          })
          .where(eq(locations.id, location.id));
        return settingsView(tx, req, location.id);
      }),
  );

  async function changeLogo(
    req: FastifyRequest,
    locationId: string,
    logo: Awaited<ReturnType<typeof receiptLogo>> | null,
  ) {
    return withTenant(db, req.user.org, async (tx) => {
      const { business } = await placeOf(tx, req, locationId);
      const [now] = await tx
        .select({ logoId: businesses.receiptLogoId })
        .from(businesses)
        .where(eq(businesses.id, business.id))
        .for('update');
      const logoId = logo
        ? await savePhoto(tx, { orgId: business.orgId, businessId: business.id }, logo)
        : null;
      await tx
        .update(businesses)
        .set({ receiptLogoId: logoId })
        .where(eq(businesses.id, business.id));
      await dropPhoto(tx, now!.logoId);
      return settingsView(tx, req, locationId);
    });
  }

  app.put(
    '/locations/:locationId/receipt-logo',
    {
      ...upload,
      preHandler: manage,
      schema: {
        ...settings,
        summary: "The business's receipt logo (JPEG, PNG or WebP, at most 5 MB)",
        body: photoInputSchema,
        response: view,
      },
    },
    async (req) => {
      await withTenant(db, req.user.org, (tx) => placeOf(tx, req, req.params.locationId));
      return changeLogo(req, req.params.locationId, await receiptLogo(req.body.photo));
    },
  );

  app.delete(
    '/locations/:locationId/receipt-logo',
    {
      preHandler: manage,
      schema: { ...settings, summary: 'Print receipts without a logo', response: view },
    },
    async (req) => changeLogo(req, req.params.locationId, null),
  );
};
