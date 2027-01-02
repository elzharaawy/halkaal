import { schema } from '@tably/db/pg';
import {
  claimedRelaySchema,
  relayCertificateRequestSchema,
  relayCertificateSchema,
  claimRelaySchema,
  createRelayPairingSchema,
  errorResponseSchema,
  STAFF_CREDIT_RELAY_VERSION,
  pollRelayPairingSchema,
  RELAY_CODE_ALPHABET,
  RELAY_CODE_LENGTH,
  RELAY_CODE_TTL_MINUTES,
  RELAY_SIGNATURE_HEADER,
  RELAY_SIGNATURE_WINDOW_MS,
  RELAY_TIMESTAMP_HEADER,
  quarantinedEventSchema,
  quarantineQuerySchema,
  keepTablysSchema,
  relayComparedSchema,
  relayCompareSchema,
  relayNewsQuerySchema,
  relayNewsSchema,
  relayEventAckSchema,
  relayEventBatchSchema,
  replayResultSchema,
  relayIdentitySchema,
  relayLocationStatusSchema,
  relayPairingCreatedSchema,
  relaySyncState,
  AFTER_REVOCATION,
  relayLeftBehindSchema,
  auditEntrySchema,
  auditQuerySchema,
  type RelayLeftBehind,
  type RelayTakeoverWire,
  relayPairingPollSchema,
  relaySignedText,
  relaySnapshotQuerySchema,
  relaySnapshotResponseSchema,
  relayUpdateQuerySchema,
  relayUpdateSchema,
  relayRolloutSchema,
  relayRolloutPatchSchema,
  relayPilotSchema,
  relayUpdateState,
  rolloutOffer,
  compareVersions,
  type RelayRollout,
  relayVersionSchema,
  tradingDay,
  uuidSchema,
  type MyShift,
  type RelayIdentity,
  type RelaySnapshot,
} from '@tably/domain';
import { relayCustomers } from '../customers/accounts';
import { isAtLeast } from '../relay/older';
import { workweekOf } from '@tably/labour';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createPublicKey, randomInt, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { z } from 'zod';
import {
  assertLocationAccess,
  canAccessLocation,
  conflict,
  isOrgWide,
  isUniqueViolation,
} from '../authz';
import type { AccessClaims } from '../auth/claims';
import { randomToken, sha256 } from '../auth/crypto';
import { relayOnlineRoutes } from './relay-online';
import { relayTableRoutes } from './relay-table';
import { relayLeaveRoutes } from './terminal-leave';
import { currentRate } from '../receipts/second-currency';
import { withTenant, type Db, type Tx } from '../db';
import { logoRaster } from '../photos';
import { loadRooms } from '../floor-rooms';
import { drawerExpenseCategories } from '../drawer-expense';
import { assertVenue } from '../head-office';
import { type RelayCertificateIssuer } from '../relay/certificates';
import { comparedOf, newsFor, othersMark, takeoverOf } from '../relay/takeover';
import { bundleFile, releasesIn } from '../relay/updates';
import { AppError, forbidden, notFound, unauthorized } from '../errors';
import { DEVICE_TOKEN_HEADER } from '../plugins/auth';
import { applyContextFor } from '../relay/apply';
import {
  aboutOf,
  applyOrQuarantine,
  heldCount,
  keepable,
  keepTablys,
  replay,
} from '../relay/quarantine';
import type { LedgerService } from '../ledger/ledger-service';
import { policyOf, rolesOf } from './clock';
import { addDays, publishedShifts, workweekStartOf } from './rota';
import { loadPosMenu } from './menu';
import { notePrinters } from '../notifications/events';
import { finishCommands, waitingCommands } from './printers';
import { finishCloses, waitingCloses } from '../cash/hq-close';
import { finishedByRelay, isWatched, waitingForRelay } from '../kitchen/hq-commands';

const {
  devices,
  photos,
  relayPairingRequests,
  locations,
  businesses,
  diningTables,
  memberships,
  users,
  roles,
  menuItems,
  menuCategories,
  itemLocationOverrides,
  relayStreams,
  relayRollouts,
  syncQuarantine,
  auditLog,
  orderCounters,
  shifts,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

export interface RelayContext {
  deviceId: string;
  deviceName: string;
  orgId: string;
  businessId: string;
  locationId: string;
  /** Set for a revoked or replaced Relay: it may only deliver what it queued before this (plan §8.5). */
  revokedAt: Date | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    relay?: RelayContext;
    /** The exact JSON text of the body, for checking a Relay's signature. */
    rawBody?: string;
  }
}

function relayCode(): string {
  let code = '';
  for (let i = 0; i < RELAY_CODE_LENGTH; i++)
    code += RELAY_CODE_ALPHABET[randomInt(0, RELAY_CODE_ALPHABET.length)];
  return code;
}

/** A valid ed25519 SPKI public key, or null. */
function publicKeyOf(base64: string) {
  try {
    const key = createPublicKey({
      key: Buffer.from(base64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

/**
 * Relay pairing and the signed requests of a paired Relay. A Relay shows a code; an admin claims it in HQ
 * for a location; the Relay collects a one-time credential by polling. Afterwards each request carries the
 * credential (x-device-token) plus an ed25519 signature over method, path, timestamp and body.
 */
export const relayRoutes: FastifyPluginAsyncZod<{
  db: Db;
  ledger: LedgerService;
  /** Signs Relay TLS certificates (null: none configured, a Relay then gets 503). */
  certificates?: RelayCertificateIssuer | null;
  /** RELAY_UPDATES_DIR: signed Relay releases (null: no updates offered). */
  updatesDir?: string | null;
}> = async (app, { db, ledger, certificates = null, updatesDir = null }) => {
  // Keep the exact body text (only for the routes in this plugin) so signatures can be checked.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    req.rawBody = text;
    try {
      done(null, text === '' ? {} : JSON.parse(text));
    } catch (err) {
      (err as { statusCode?: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  const lastSeen = new Map<string, number>();

  /**
   * preHandler: a paired Relay with a valid credential and signature. A revoked one is refused, except by
   * `requireRelayOrRevoked` (its queued events still come in, plan §8.5).
   */
  const requireRelay = (req: FastifyRequest) => checkRelay(req, false);
  const requireRelayOrRevoked = (req: FastifyRequest) => checkRelay(req, true);
  const checkRelay = async (req: FastifyRequest, allowRevoked: boolean) => {
    const token = req.headers[DEVICE_TOKEN_HEADER];
    const timestamp = req.headers[RELAY_TIMESTAMP_HEADER];
    const signature = req.headers[RELAY_SIGNATURE_HEADER];
    if (typeof token !== 'string' || typeof timestamp !== 'string' || typeof signature !== 'string')
      throw unauthorized('Relay credential and signature required', 'RELAY_UNAUTHORIZED');
    if (Math.abs(Date.now() - Number(timestamp)) > RELAY_SIGNATURE_WINDOW_MS)
      // The cloud's time comes back, so the Relay can show how far off its clock is.
      throw new AppError(
        401,
        'RELAY_CLOCK_SKEW',
        'The Relay clock is too far from the cloud: check its time',
        { cloudTime: new Date().toISOString() },
      );
    const result = await db.execute<{
      device_id: string;
      device_name: string;
      org_id: string;
      business_id: string;
      location_id: string;
      public_key: string | null;
      revoked_at: Date | string | null;
    }>(sql`select * from auth_relay_by_token_hash(${sha256(token)})`);
    const found = result.rows[0];
    const row = found && (allowRevoked || !found.revoked_at) ? found : undefined;
    const key = row?.public_key ? publicKeyOf(row.public_key) : null;
    const text = relaySignedText(req.method, req.url, timestamp, sha256(req.rawBody ?? ''));
    if (!row || !key || !verify(null, Buffer.from(text), key, Buffer.from(signature, 'base64')))
      throw unauthorized('Unknown, revoked or unsigned Relay', 'RELAY_UNAUTHORIZED');
    // "Online · 12s ago" in HQ, recorded at most every 30 s.
    const now = Date.now();
    if (!row.revoked_at && now - (lastSeen.get(row.device_id) ?? 0) > 30_000) {
      lastSeen.set(row.device_id, now);
      await withTenant(db, row.org_id, (tx) =>
        tx
          .update(devices)
          .set({ lastSeenAt: new Date(now) })
          .where(eq(devices.id, row.device_id)),
      );
    }
    req.relay = {
      deviceId: row.device_id,
      deviceName: row.device_name,
      orgId: row.org_id,
      businessId: row.business_id,
      locationId: row.location_id,
      revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    };
  };

  async function identity(orgId: string, deviceId: string): Promise<RelayIdentity> {
    const [row] = await withTenant(db, orgId, (tx) =>
      tx
        .select({
          deviceId: devices.id,
          name: devices.name,
          orgId: devices.orgId,
          businessId: devices.businessId,
          businessName: businesses.name,
          locationId: devices.locationId,
          locationName: locations.name,
        })
        .from(devices)
        .innerJoin(locations, eq(locations.id, devices.locationId))
        .innerJoin(businesses, eq(businesses.id, devices.businessId))
        .where(eq(devices.id, deviceId)),
    );
    if (!row) throw notFound('Relay not found');
    return row;
  }

  // Online orders at the Relay's location (phase 7 slice 7): signed like everything else here.
  await app.register(relayOnlineRoutes, { db, requireRelay });
  await app.register(relayTableRoutes, { db, requireRelay });
  await app.register(relayLeaveRoutes, { db, requireRelay });

  // Public: an unpaired Relay has no identity yet.
  app.post(
    '/relay/pairing-requests',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['relays'],
        summary: 'An unpaired Relay asks for a 6-character code to show (valid 10 minutes)',
        body: createRelayPairingSchema,
        response: { 201: relayPairingCreatedSchema, 400: errorResponseSchema },
      },
    },
    async (req, reply) => {
      if (!publicKeyOf(req.body.publicKey))
        throw new AppError(400, 'INVALID_PUBLIC_KEY', 'The public key must be an ed25519 SPKI key');
      // Housekeeping: requests a day past their expiry are of no use to anyone.
      await db
        .delete(relayPairingRequests)
        .where(lt(relayPairingRequests.expiresAt, sql`now() - interval '1 day'`));
      const pollSecret = randomToken();
      const expiresAt = new Date(Date.now() + RELAY_CODE_TTL_MINUTES * 60_000);
      for (let attempt = 0; attempt < 10; attempt++) {
        const code = relayCode();
        try {
          const [row] = await db
            .insert(relayPairingRequests)
            .values({
              codeHash: sha256(code),
              pollSecretHash: sha256(pollSecret),
              publicKey: req.body.publicKey,
              relayVersion: req.body.version,
              network: req.body.network,
              expiresAt,
            })
            .returning({ id: relayPairingRequests.id });
          return reply
            .code(201)
            .send({ requestId: row!.id, code, pollSecret, expiresAt: expiresAt.toISOString() });
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
        }
      }
      throw new AppError(503, 'PAIRING_CODE_UNAVAILABLE', 'Could not make a code, try again');
    },
  );

  // Public, but only the Relay that asked knows the poll secret.
  app.post(
    '/relay/pairing-requests/:id/poll',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['relays'],
        summary:
          'The Relay checks whether its code was entered in HQ; once paired, it gets its credential (once)',
        params: z.object({ id: uuidSchema }),
        body: pollRelayPairingSchema,
        response: {
          200: relayPairingPollSchema,
          400: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (req) => {
      const [row] = await db
        .select()
        .from(relayPairingRequests)
        .where(eq(relayPairingRequests.id, req.params.id));
      if (!row || row.pollSecretHash !== sha256(req.body.pollSecret) || row.collectedAt)
        throw notFound('Unknown pairing request');
      if (!row.claimedAt || !row.claimedDeviceId || !row.claimedOrgId) {
        return row.expiresAt.getTime() < Date.now()
          ? { status: 'expired' as const }
          : { status: 'pending' as const, expiresAt: row.expiresAt.toISOString() };
      }
      // Make the credential now and keep only its hash: the request is used up in the same step.
      const credential = randomToken();
      const [collected] = await db
        .update(relayPairingRequests)
        .set({ collectedAt: new Date() })
        .where(and(eq(relayPairingRequests.id, row.id), isNull(relayPairingRequests.collectedAt)))
        .returning({ id: relayPairingRequests.id });
      if (!collected) throw notFound('Unknown pairing request');
      await withTenant(db, row.claimedOrgId, (tx) =>
        tx
          .update(devices)
          .set({ tokenHash: sha256(credential) })
          .where(eq(devices.id, row.claimedDeviceId!)),
      );
      return {
        status: 'paired' as const,
        credential,
        relay: await identity(row.claimedOrgId, row.claimedDeviceId),
      };
    },
  );

  /** The location's current Relay and what replacing it would leave behind (plan §8.5). */
  async function leftBehind(tx: Tx, locationId: string): Promise<RelayLeftBehind | null> {
    const [current] = await tx
      .select({
        deviceId: devices.id,
        name: devices.name,
        lastSeenAt: devices.lastSeenAt,
        lastSyncAt: relayStreams.lastBatchAt,
        queuedEvents: relayStreams.queuePending,
        queuedSince: relayStreams.queueOldestAt,
      })
      .from(devices)
      .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
      .where(
        and(
          eq(devices.locationId, locationId),
          eq(devices.kind, 'relay'),
          isNull(devices.revokedAt),
        ),
      );
    if (!current) return null;
    const [drawer] = await tx
      .select({
        id: shifts.id,
        openedAt: shifts.openedAt,
        openedByName: shifts.openedByName,
        openingFloatMinor: shifts.openingFloatMinor,
      })
      .from(shifts)
      .where(and(eq(shifts.locationId, locationId), eq(shifts.status, 'open')));
    return {
      deviceId: current.deviceId,
      name: current.name,
      lastSeenAt: current.lastSeenAt?.toISOString() ?? null,
      lastSyncAt: current.lastSyncAt?.toISOString() ?? null,
      queuedEvents: current.queuedEvents ?? 0,
      queuedSince: current.queuedSince?.toISOString() ?? null,
      openShift: drawer ? { ...drawer, openedAt: drawer.openedAt.toISOString() } : null,
    };
  }

  app.get(
    '/locations/:locationId/relay',
    {
      preHandler: app.requirePermission('devices:manage'),
      config: { feature: 'relay' },
      schema: {
        tags: ['relays'],
        summary:
          "The location's Relay and what replacing it would leave behind (queued changes, an open drawer)",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: z.object({ relay: relayLeftBehindSchema.nullable() }), ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      return withTenant(db, c.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(c, loc);
        return { relay: await leftBehind(tx, loc.id) };
      });
    },
  );

  app.post(
    '/locations/:locationId/relays',
    {
      preHandler: app.requirePermission('devices:manage'),
      config: { feature: 'relay' },
      schema: {
        tags: ['relays'],
        summary: 'Pair a Relay with this location by the code it shows',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: claimRelaySchema,
        response: { 201: claimedRelaySchema, ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      try {
        const claimed = await withTenant(db, c.org, async (tx) => {
          const [loc] = await tx
            .select()
            .from(locations)
            .where(eq(locations.id, req.params.locationId));
          if (!loc) throw notFound('Location not found');
          assertLocationAccess(c, loc);
          await assertVenue(tx, loc.id);
          const [request] = await tx
            .select()
            .from(relayPairingRequests)
            .where(eq(relayPairingRequests.codeHash, sha256(req.body.code)))
            .for('update');
          if (!request || request.claimedAt || request.expiresAt.getTime() < Date.now())
            throw new AppError(
              404,
              'INVALID_PAIRING_CODE',
              'That code is wrong or has expired: check the Relay screen',
            );
          const [current] = await tx
            .select({ id: devices.id })
            .from(devices)
            .where(
              and(
                eq(devices.locationId, loc.id),
                eq(devices.kind, 'relay'),
                isNull(devices.revokedAt),
              ),
            );
          if (current && !req.body.replace)
            throw conflict(
              'This location already has a Relay. Replace it to pair this one.',
              'RELAY_EXISTS',
            );
          // A drawer still open here is taken over by the Relay with its first HQ data (relay/takeover.ts).
          // Its events queued before now still come in; anything it does after is held (plan §8.5).
          const replaced = current ? await leftBehind(tx, loc.id) : null;
          if (current)
            await tx
              .update(devices)
              .set({ revokedAt: new Date() })
              .where(eq(devices.id, current.id));
          const [device] = await tx
            .insert(devices)
            .values({
              orgId: c.org,
              businessId: loc.businessId,
              locationId: loc.id,
              name: req.body.name,
              kind: 'relay',
              // Unusable until the Relay collects its credential (only that one's hash is kept).
              tokenHash: sha256(randomToken()),
              publicKey: request.publicKey,
            })
            .returning({ id: devices.id, name: devices.name, locationId: devices.locationId });
          await tx
            .update(relayPairingRequests)
            .set({ claimedAt: new Date(), claimedDeviceId: device!.id, claimedOrgId: c.org })
            .where(eq(relayPairingRequests.id, request.id));
          return {
            device: device!,
            version: request.relayVersion,
            network: request.network,
            replaced,
          };
        });
        return reply.code(201).send(claimed);
      } catch (error) {
        if (isUniqueViolation(error))
          throw conflict('This location already has a Relay', 'RELAY_EXISTS');
        throw error;
      }
    },
  );

  /** The HQ data the Relay runs its location on (see relaySnapshotSchema). Deterministic order. */
  async function snapshotOf(
    relay: RelayContext,
    /** It refuses the devices HQ revoked, when told which. */
    withRevoked: boolean,
  ): Promise<{ snapshot: RelaySnapshot; untold: string[] }> {
    return withTenant(db, relay.orgId, async (tx) => {
      const [place] = await tx
        .select({ location: locations, business: businesses })
        .from(locations)
        .innerJoin(businesses, eq(businesses.id, locations.businessId))
        .where(eq(locations.id, relay.locationId));
      if (!place) throw notFound('Location not found');
      const { location: loc, business: biz } = place;
      // Items 86'd here stay in the copy, so the kitchen screen can bring them back offline.
      const menu = await loadPosMenu(tx, loc.id, { includeUnavailable: true });
      const unavailable = await tx
        .select({ id: itemLocationOverrides.itemId })
        .from(itemLocationOverrides)
        .where(
          and(
            eq(itemLocationOverrides.locationId, loc.id),
            eq(itemLocationOverrides.isAvailable, false),
          ),
        )
        .orderBy(asc(itemLocationOverrides.itemId));
      const itemIds = menu.categories.flatMap((c) => c.items.map((i) => i.id)).sort();
      const accounts = itemIds.length
        ? await tx
            .select({ id: menuItems.id, account: menuCategories.revenueAccountId })
            .from(menuItems)
            .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
            .where(inArray(menuItems.id, itemIds))
        : [];
      const accountOf = new Map(accounts.map((a) => [a.id, a.account]));
      const tables = await tx
        .select()
        .from(diningTables)
        .where(eq(diningTables.locationId, loc.id))
        .orderBy(asc(diningTables.name), asc(diningTables.id));
      const staff = await tx
        .select({
          membershipId: memberships.id,
          userId: users.id,
          displayName: users.displayName,
          roleKey: roles.key,
          roleName: roles.name,
          permissions: roles.permissions,
          pinHash: memberships.pinHash,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        .where(
          and(
            eq(memberships.isActive, true),
            eq(users.isActive, true),
            isNotNull(memberships.pinHash),
            or(
              eq(memberships.locationId, loc.id),
              and(
                isNull(memberships.locationId),
                or(isNull(memberships.businessId), eq(memberships.businessId, loc.businessId)),
              ),
            ),
          ),
        )
        .orderBy(asc(memberships.id));
      const tablets = await tx
        .select({
          id: devices.id,
          name: devices.name,
          kind: devices.kind,
          tokenHash: devices.tokenHash,
        })
        .from(devices)
        .where(
          and(eq(devices.locationId, loc.id), isNull(devices.revokedAt), ne(devices.kind, 'relay')),
        )
        .orderBy(asc(devices.id));
      // Of the whole organisation: a PC that moved to another location still has the tablets it paired before.
      const revoked = withRevoked
        ? await tx
            .select({
              id: devices.id,
              tokenHash: devices.tokenHash,
              locationId: devices.locationId,
              toldAt: devices.relayToldAt,
            })
            .from(devices)
            .where(and(isNotNull(devices.revokedAt), ne(devices.kind, 'relay')))
            .orderBy(asc(devices.id))
        : null;
      // Job roles each person may clock in as today (phase 6 slice 3): names only, never pay.
      const today = tradingDay(new Date(), loc.timezone, loc.dayRolloverHour);
      const jobRolesOf = new Map<string, Awaited<ReturnType<typeof rolesOf>>>();
      for (const m of staff)
        jobRolesOf.set(m.membershipId, await rolesOf(tx, loc.businessId, m.membershipId, today));
      const breakPolicy = await policyOf(tx, loc.id);
      // Published rota shifts, this workweek and the next (phase 6 slice 5): "My week" on the tablet, offline too.
      const workweekStart = await workweekStartOf(tx, loc.id);
      const weekStart = workweekOf(today, workweekStart);
      const rotaOf = new Map<string, MyShift[]>();
      for (const { membershipId, ...s } of await publishedShifts(
        tx,
        loc.id,
        weekStart,
        addDays(weekStart, 13),
      ))
        rotaOf.set(membershipId, [...(rotaOf.get(membershipId) ?? []), s]);
      const snapshot: RelaySnapshot = {
        location: {
          id: loc.id,
          name: loc.name,
          timezone: loc.timezone,
          dayRolloverHour: loc.dayRolloverHour,
          address: [loc.addressLine1, [loc.city, loc.postcode].filter(Boolean).join(' ')].filter(
            (x): x is string => !!x,
          ),
        },
        business: {
          id: biz.id,
          name: biz.name,
          legalName: biz.legalName,
          taxId: biz.taxNumber,
          currency: biz.currency,
        },
        receipt: {
          footer: biz.receiptFooter,
          showAddress: biz.receiptShowAddress,
          showTaxNumber: biz.receiptShowTaxNumber,
          logoPhotoId: biz.receiptLogoId,
          logo: await logoRaster(tx, biz.receiptLogoId),
          second: await currentRate(tx, biz.id),
        },
        menu,
        unavailableItemIds: unavailable.map((u) => u.id).filter((id) => itemIds.includes(id)),
        revenueAccounts: Object.fromEntries(itemIds.map((id) => [id, accountOf.get(id) ?? null])),
        tables: tables.map((t) => ({
          id: t.id,
          name: t.name,
          area: t.area,
          seats: t.seats,
          posX: t.posX,
          posY: t.posY,
          isActive: t.isActive,
        })),
        rooms: await loadRooms(tx, loc.id),
        staff: staff.map((m) => ({
          ...m,
          pinHash: m.pinHash!,
          jobRoles: jobRolesOf.get(m.membershipId) ?? [],
          rota: rotaOf.get(m.membershipId) ?? [],
        })),
        breakPolicy,
        workweekStart,
        expenseCategories: await drawerExpenseCategories(tx, loc.businessId),
        devices: tablets.map((d) => ({ ...d, kind: d.kind as 'terminal' | 'kds' })),
        ...(revoked && { revokedTokenHashes: revoked.map((d) => d.tokenHash) }),
      };
      const untold = (revoked ?? []).filter((d) => d.locationId === loc.id && !d.toldAt);
      return { snapshot, untold: untold.map((d) => d.id) };
    });
  }

  app.get(
    '/relay/snapshot',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          "HQ data for the Relay's location (menu, tables, staff with PIN hashes, tablets); unchanged since `since` returns just the version",
        querystring: relaySnapshotQuerySchema,
        response: { 200: relaySnapshotResponseSchema, ...errors },
      },
    },
    async (req) => {
      const relay = req.relay!;
      const { snapshot, untold } = await snapshotOf(relay, req.query.revoked === '1');
      const version = sha256(JSON.stringify(snapshot));
      // It names the copy it holds: only now is it sure that it refuses these (the answer with that copy may be lost).
      if (req.query.since === version && untold.length > 0)
        await withTenant(db, relay.orgId, (tx) =>
          tx.update(devices).set({ relayToldAt: new Date() }).where(inArray(devices.id, untold)),
        );
      // The latest two trading days cover a Relay asking just after the day rolled over.
      const counters = await withTenant(db, relay.orgId, (tx) =>
        tx
          .select({ tradingDay: orderCounters.tradingDay, lastNumber: orderCounters.lastNumber })
          .from(orderCounters)
          .where(eq(orderCounters.locationId, relay.locationId))
          .orderBy(desc(orderCounters.tradingDay))
          .limit(2),
      );
      const people = await withTenant(db, relay.orgId, async (tx) => {
        // Before the balances: an event applied in between is counted twice for a moment, never missed.
        const [stream] = await tx
          .select({ lastSeq: relayStreams.lastSeq, version: relayStreams.softwareVersion })
          .from(relayStreams)
          .where(eq(relayStreams.deviceId, relay.deviceId));
        return relayCustomers(
          tx,
          relay.businessId,
          stream?.lastSeq ?? 0,
          req.query.customers,
          // An older one would take staff for guests, and ask no manager.
          isAtLeast(stream?.version, STAFF_CREDIT_RELAY_VERSION),
        );
      });
      if (req.query.since === version)
        return { changed: false as const, version, orderCounters: counters, customers: people };
      // The first answer (no copy yet) also hands over the live data the Relay takes over.
      const takeover =
        req.query.since === undefined
          ? ((await withTenant(db, relay.orgId, (tx) =>
              takeoverOf(tx, relay.locationId, relay.deviceId),
            )) as unknown as RelayTakeoverWire)
          : undefined;
      return {
        changed: true as const,
        version,
        snapshot,
        orderCounters: counters,
        customers: people,
        takeover,
      };
    },
  );

  app.get(
    '/relay/news',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          "What changed at the Relay's location without it: changes another Relay sent late, and what HQ set aside or settled (ids only)",
        querystring: relayNewsQuerySchema,
        response: { 200: relayNewsSchema, ...errors },
      },
    },
    async (req) => {
      const relay = req.relay!;
      const since = req.query.since ? new Date(req.query.since) : null;
      return withTenant(db, relay.orgId, (tx) =>
        newsFor(tx, relay.locationId, relay.deviceId, since),
      );
    },
  );

  app.post(
    '/relay/compare',
    {
      preHandler: requireRelay,
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: {
        tags: ['relays'],
        summary:
          "How Tably has these bills, drawers and time entries of the Relay's location now, and what about them waits in HQ. Changes nothing.",
        body: relayCompareSchema,
        response: { 200: relayComparedSchema, ...errors },
      },
    },
    async (req) => {
      const relay = req.relay!;
      const compared = await withTenant(db, relay.orgId, (tx) =>
        comparedOf(tx, relay.locationId, relay.deviceId, req.body),
      );
      return compared as unknown as z.input<typeof relayComparedSchema>;
    },
  );

  app.post(
    '/relay/certificate',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          "A TLS certificate for the Relay's own name (`*.r<device id>.<domain>`), for the public key it sends; the private key never leaves the Relay",
        body: relayCertificateRequestSchema,
        response: { 200: relayCertificateSchema, ...errors, 503: errorResponseSchema },
      },
    },
    async (req) => {
      if (!certificates)
        throw new AppError(
          503,
          'CERTIFICATES_UNAVAILABLE',
          'This cloud is not set up to issue Relay certificates',
        );
      try {
        return certificates.issue(req.relay!.deviceId, req.body.publicKey);
      } catch (err) {
        throw new AppError(400, 'INVALID_PUBLIC_KEY', (err as Error).message);
      }
    },
  );

  // Software updates (plan §10): the Relay asks, downloads, checks the release signature itself and installs when
  // its drawer is closed and its outbox empty.
  app.get(
    '/relay/update',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          "The newest Relay release after the caller's version (signed by the Tably release key, which the Relay checks)",
        querystring: relayUpdateQuerySchema,
        response: { 200: relayUpdateSchema, ...errors },
      },
    },
    async (req) => {
      const relay = req.relay!;
      // The organisation's rollout decides: pilots first, then everyone, nothing while paused.
      const { rollout, pilot } = await withTenant(db, relay.orgId, async (tx) => ({
        rollout: await rolloutOf(tx),
        pilot:
          (
            await tx
              .select({ pilot: locations.relayPilot })
              .from(locations)
              .where(eq(locations.id, relay.locationId))
          )[0]?.pilot ?? false,
      }));
      const releases = updatesDir ? releasesIn(updatesDir) : [];
      const version = rolloutOffer(releases, req.query.current, rollout, pilot);
      const release = releases.find((r) => r.version === version);
      if (!release) return { available: false as const };
      req.log.info(
        { relay: relay.deviceId, from: req.query.current, to: release.version, pilot },
        'Relay update offered',
      );
      return {
        available: true as const,
        ...release,
        url: `/relay/updates/${release.version}/bundle`,
      };
    },
  );

  app.get(
    '/relay/updates/:version/bundle',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: 'Download a Relay release bundle (gzip; check its size, SHA-256 and signature)',
        params: z.object({ version: relayVersionSchema }),
        // The bytes as they are (a stream is never serialized).
        response: { 200: z.unknown(), ...errors },
      },
    },
    async (req, reply) => {
      const release = updatesDir
        ? releasesIn(updatesDir).find((r) => r.version === req.params.version)
        : undefined;
      if (!release || !updatesDir) throw notFound('No such Relay release');
      return reply
        .type('application/octet-stream')
        .header('content-length', release.size)
        .send(createReadStream(bundleFile(updatesDir, release.version)));
    },
  );

  /** The organisation's rollout (defaults until HQ first changes it: no release to everyone, not paused). */
  async function rolloutOf(tx: Tx) {
    const [row] = await tx.select().from(relayRollouts);
    return {
      everyoneVersion: row?.everyoneVersion ?? null,
      paused: row?.paused ?? false,
      updatedAt: row?.updatedAt ?? null,
      updatedByName: row?.updatedByName ?? null,
    };
  }

  async function rolloutView(c: FastifyRequest['user']): Promise<RelayRollout> {
    const releases = updatesDir ? releasesIn(updatesDir) : [];
    return withTenant(db, c.org, async (tx) => {
      const rollout = await rolloutOf(tx);
      const locs = (
        await tx
          .select({
            id: locations.id,
            businessId: locations.businessId,
            name: locations.name,
            pilot: locations.relayPilot,
          })
          .from(locations)
          .where(eq(locations.kind, 'venue'))
          .orderBy(asc(locations.name))
      ).filter((l) => canAccessLocation(c, l));
      const relays = await tx
        .select({ device: devices, stream: relayStreams })
        .from(devices)
        .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
        .where(and(eq(devices.kind, 'relay'), isNull(devices.revokedAt)));
      const newest = releases[0]?.version ?? null;
      return {
        releases: releases
          .slice(0, 10)
          .map((r) => ({ version: r.version, createdAt: r.createdAt })),
        everyoneVersion: rollout.everyoneVersion,
        paused: rollout.paused,
        updatedAt: rollout.updatedAt ? rollout.updatedAt.toISOString() : null,
        updatedByName: rollout.updatedByName,
        updatesConfigured: updatesDir !== null,
        canManage: isOrgWide(c),
        locations: locs.map((l) => {
          const r = relays.find((x) => x.device.locationId === l.id);
          const software = r?.stream?.software ?? null;
          const offered = software
            ? rolloutOffer(releases, software.version, rollout, l.pilot)
            : null;
          const pausedWithNewer =
            rollout.paused &&
            !!software &&
            !!newest &&
            compareVersions(newest, software.version) > 0;
          return {
            locationId: l.id,
            locationName: l.name,
            pilot: l.pilot,
            relay: r
              ? {
                  relayId: r.device.id,
                  relayName: r.device.name,
                  lastSeenAt: r.device.lastSeenAt ? r.device.lastSeenAt.toISOString() : null,
                  software,
                }
              : null,
            offered,
            state: r ? relayUpdateState(software, offered, pausedWithNewer) : 'unknown',
          };
        }),
      };
    });
  }

  /** Pausing, releasing to everyone and choosing pilots act on every location: org-wide access only. */
  const assertOrgWide = (c: FastifyRequest['user']) => {
    if (!isOrgWide(c))
      throw forbidden('Relay updates are managed for the whole organisation', 'OUT_OF_SCOPE');
  };

  async function changedBy(tx: Tx, userId: string) {
    const [me] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    return me?.name ?? 'HQ';
  }

  app.get(
    '/relay-rollout',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary:
          "Relay software updates: published releases, the rollout (pilots, everyone, paused) and each location's Relay version and update state",
        security: bearer,
        response: { 200: relayRolloutSchema, ...errors },
      },
    },
    async (req) => rolloutView(req.user),
  );

  app.patch(
    '/relay-rollout',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary: 'Pause or resume Relay updates, or release a published version to every location',
        security: bearer,
        body: relayRolloutPatchSchema,
        response: { 200: relayRolloutSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      assertOrgWide(c);
      const { paused, everyoneVersion } = req.body;
      if (
        everyoneVersion &&
        !(updatesDir ? releasesIn(updatesDir) : []).some((r) => r.version === everyoneVersion)
      )
        throw notFound(`No published Relay release ${everyoneVersion}`);
      await withTenant(db, c.org, async (tx) => {
        const name = await changedBy(tx, c.sub);
        const set = {
          ...(paused !== undefined ? { paused } : {}),
          ...(everyoneVersion !== undefined ? { everyoneVersion } : {}),
          updatedByName: name,
          updatedAt: new Date(),
        };
        await tx
          .insert(relayRollouts)
          .values({ orgId: c.org, ...set })
          .onConflictDoUpdate({ target: relayRollouts.orgId, set });
      });
      req.log.info({ paused, everyoneVersion }, 'Relay rollout changed');
      return rolloutView(c);
    },
  );

  app.put(
    '/locations/:id/relay-pilot',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary: 'Make a location a pilot (it gets new Relay releases first) or a regular one',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: relayPilotSchema,
        response: { 200: relayRolloutSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      assertOrgWide(c);
      await withTenant(db, c.org, async (tx) => {
        const rows = await tx
          .update(locations)
          .set({ relayPilot: req.body.pilot })
          .where(eq(locations.id, req.params.id))
          .returning({ id: locations.id });
        if (rows.length === 0) throw notFound('Location not found');
      });
      return rolloutView(c);
    },
  );

  app.get(
    '/relay/me',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: 'The signed-in Relay: which organisation, business and location it serves',
        response: { 200: relayIdentitySchema, ...errors },
      },
    },
    async (req) => identity(req.relay!.orgId, req.relay!.deviceId),
  );
  /** What applying a Relay's events needs: its location's clock and currency, and the ledger. */
  const applyContext = (tx: Tx, relay: { deviceId: string; locationId: string }) =>
    applyContextFor(tx, relay, ledger);

  app.get(
    '/audit-log',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary:
          'The audit log, newest first: for now, changes made on a Relay by staff HQ had already removed',
        security: bearer,
        querystring: auditQuerySchema,
        response: { 200: z.object({ entries: z.array(auditEntrySchema) }), ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      const rows = await withTenant(db, c.org, async (tx) => {
        const list = await tx
          .select({ a: auditLog, relayName: devices.name, loc: locations })
          .from(auditLog)
          .innerJoin(locations, eq(locations.id, auditLog.locationId))
          .leftJoin(devices, eq(devices.id, auditLog.deviceId))
          .where(
            and(
              req.query.locationId ? eq(auditLog.locationId, req.query.locationId) : undefined,
              req.query.kind ? eq(auditLog.kind, req.query.kind) : undefined,
            ),
          )
          .orderBy(desc(auditLog.occurredAt), desc(auditLog.seq))
          .limit(200);
        return list.filter((r) => canAccessLocation(c, r.loc));
      });
      return {
        entries: rows.map(({ a, relayName }) => ({
          id: a.id,
          locationId: a.locationId,
          kind: a.kind,
          membershipId: a.membershipId,
          actorName: a.actorName,
          summary: a.summary,
          details: a.details,
          relayName,
          seq: a.seq,
          occurredAt: a.occurredAt.toISOString(),
          createdAt: a.createdAt.toISOString(),
        })),
      };
    },
  );

  app.get(
    '/sync-quarantine',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary:
          'Relay events the cloud could not apply (and those held behind them), oldest first',
        security: bearer,
        querystring: quarantineQuerySchema,
        response: { 200: z.object({ events: z.array(quarantinedEventSchema) }), ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      const rows = await withTenant(db, c.org, async (tx) => {
        const list = await tx
          .select({ q: syncQuarantine, relayName: devices.name, loc: locations })
          .from(syncQuarantine)
          .innerJoin(devices, eq(devices.id, syncQuarantine.deviceId))
          .innerJoin(locations, eq(locations.id, syncQuarantine.locationId))
          .where(
            and(
              req.query.locationId
                ? eq(syncQuarantine.locationId, req.query.locationId)
                : undefined,
              req.query.status === 'all' ? undefined : eq(syncQuarantine.status, req.query.status),
            ),
          )
          .orderBy(asc(syncQuarantine.occurredAt), asc(syncQuarantine.seq))
          .limit(500);
        const mine = list.filter((r) => canAccessLocation(c, r.loc));
        const may = await keepable(
          tx,
          mine.map((r) => r.q),
        );
        return mine.map((r) => ({ ...r, canKeep: may.has(r.q.id) }));
      });
      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      return {
        events: rows.map(({ q, relayName, canKeep }) => ({
          id: q.id,
          locationId: q.locationId,
          relayId: q.deviceId,
          relayName,
          seq: q.seq,
          type: q.type,
          aggregateId: q.aggregateId,
          ...aboutOf(q.payload),
          occurredAt: q.occurredAt.toISOString(),
          reasonCode: q.reasonCode,
          reason: q.reason,
          status: q.status as 'open' | 'replayed',
          quarantinedAt: q.quarantinedAt.toISOString(),
          lastTriedAt: iso(q.lastTriedAt),
          resolvedAt: iso(q.resolvedAt),
          resolvedByName: q.resolvedByName,
          keptReason: q.keptReason,
          canKeep,
        })),
      };
    },
  );

  /** An event that waits, for somebody who may settle it, and their name. */
  async function waitingEvent(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx
      .select({ q: syncQuarantine, loc: locations })
      .from(syncQuarantine)
      .innerJoin(locations, eq(locations.id, syncQuarantine.locationId))
      .where(eq(syncQuarantine.id, id));
    if (!row) throw notFound('Quarantined event not found');
    assertLocationAccess(c, row.loc);
    if (row.q.status !== 'open')
      throw conflict('This event was already replayed', 'ALREADY_REPLAYED');
    const [me] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, c.sub));
    return { event: row.q, by: me?.name ?? 'HQ' };
  }

  app.post(
    '/sync-quarantine/:id/replay',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary:
          'Apply a quarantined event again once its cause is fixed: it and the events held behind it go in order, until one fails again',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: replayResultSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      return withTenant(db, c.org, async (tx) => {
        const { event, by } = await waitingEvent(tx, c, req.params.id);
        return replay(tx, (r) => applyContext(tx, r), event, by);
      });
    },
  );

  app.post(
    '/sync-quarantine/:id/keep',
    {
      preHandler: app.requirePermission('devices:manage'),
      schema: {
        tags: ['relays'],
        summary:
          "Keep Tably's version: close what a replaced Relay did with this bill or drawer without booking it, with a reason. It stays on record; what waited behind it is applied",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: keepTablysSchema,
        response: { 200: replayResultSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      return withTenant(db, c.org, async (tx) => {
        const { event, by } = await waitingEvent(tx, c, req.params.id);
        if (!(await keepable(tx, [event])).has(event.id))
          throw conflict(
            'This change is not in Tably yet, and nothing else happened with it since: fix the reason and try it again',
            'NOT_KEEPABLE',
          );
        return keepTablys(tx, (r) => applyContext(tx, r), event, by, req.body.reason);
      });
    },
  );

  app.get(
    '/relays/status',
    {
      preHandler: app.requireAuth,
      schema: {
        tags: ['relays'],
        summary:
          "How each location's Relay is doing (for HQ's Relay card): synced, pending, offline or needing attention",
        security: bearer,
        response: { 200: z.object({ relays: z.array(relayLocationStatusSchema) }), ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      const rows = await withTenant(db, c.org, async (tx) => {
        const relays = await tx
          .select({ device: devices, loc: locations, stream: relayStreams })
          .from(devices)
          .innerJoin(locations, eq(locations.id, devices.locationId))
          .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
          .where(and(eq(devices.kind, 'relay'), isNull(devices.revokedAt)))
          .orderBy(asc(locations.name));
        const held = await tx
          .select({ deviceId: syncQuarantine.deviceId, n: count() })
          .from(syncQuarantine)
          .where(eq(syncQuarantine.status, 'open'))
          .groupBy(syncQuarantine.deviceId);
        const tablets = await tx
          .select({ locationId: devices.locationId, kind: devices.kind, n: count() })
          .from(devices)
          .where(and(isNull(devices.revokedAt), ne(devices.kind, 'relay')))
          .groupBy(devices.locationId, devices.kind);
        return { relays: relays.filter((r) => canAccessLocation(c, r.loc)), held, tablets };
      });
      const now = Date.now();
      const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
      const tabletsAt = (locationId: string, kind: string) =>
        rows.tablets.find((t) => t.locationId === locationId && t.kind === kind)?.n ?? 0;
      return {
        relays: rows.relays.map(({ device, loc, stream }) => {
          const status = {
            lastSeenAt: iso(device.lastSeenAt),
            queuePending: stream?.queuePending ?? 0,
            held: rows.held.find((h) => h.deviceId === device.id)?.n ?? 0,
          };
          return {
            relayId: device.id,
            relayName: device.name,
            locationId: loc.id,
            locationName: loc.name,
            state: relaySyncState(status, now),
            ...status,
            lastSyncAt: iso(stream?.lastBatchAt),
            tablets: tabletsAt(loc.id, 'terminal'),
            kitchenScreens: tabletsAt(loc.id, 'kds'),
            version: stream?.softwareVersion ?? null,
          };
        }),
      };
    },
  );

  app.post(
    '/relay/events',
    {
      preHandler: requireRelayOrRevoked,
      // A batch is at most 512 KB of events (plus their envelopes).
      bodyLimit: 2 * 1024 * 1024,
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: {
        tags: ['relays'],
        summary:
          "Up-sync: the Relay's next events, in seq order. Applied once each (a seq already applied is skipped), so a batch can be sent again safely.",
        body: relayEventBatchSchema,
        response: { 200: relayEventAckSchema, ...errors },
      },
    },
    async (req) => {
      const relay = req.relay!;
      const { events, sentAt, queue, software, printers, printerResults, closeResults } = req.body;
      const { kitchenResults } = req.body;
      const receivedAt = new Date();
      for (const [i, e] of events.entries())
        if (e.seq !== events[0]!.seq + i)
          throw new AppError(
            400,
            'BATCH_NOT_CONSECUTIVE',
            'Events in a batch must have consecutive seqs',
          );
      return withTenant(db, relay.orgId, async (tx) => {
        await tx
          .insert(relayStreams)
          .values({ deviceId: relay.deviceId, orgId: relay.orgId, locationId: relay.locationId })
          .onConflictDoNothing({ target: relayStreams.deviceId });
        // One batch at a time per Relay: a retry that overlaps a slow first attempt waits, then skips.
        const [stream] = await tx
          .select()
          .from(relayStreams)
          .where(eq(relayStreams.deviceId, relay.deviceId))
          .for('update');
        const clockOffsetMs = receivedAt.getTime() - Date.parse(sentAt);
        const ctx = { ...(await applyContext(tx, relay)), clockOffsetMs };
        let last = stream!.lastSeq;
        const first = events[0];
        if (first && first.seq > last + 1)
          throw new AppError(
            409,
            'SEQ_GAP',
            `The cloud has events up to ${last}; send from ${last + 1}`,
            { lastSeq: last },
          );
        let applied = 0;
        let skipped = 0;
        let quarantined = 0;
        for (const event of events) {
          if (event.seq <= last) {
            skipped += 1;
            continue;
          }
          // A replaced Relay's events are accepted up to its revocation; later ones are held for HQ to check.
          const late =
            relay.revokedAt && Date.parse(event.occurredAt) > relay.revokedAt.getTime()
              ? {
                  code: AFTER_REVOCATION,
                  message: `Made on ${relay.deviceName} after it was replaced or revoked`,
                }
              : null;
          if (await applyOrQuarantine(tx, ctx, event, late)) {
            quarantined += 1;
            req.log.warn({ seq: event.seq, type: event.type }, 'relay event quarantined');
          } else applied += 1;
          last = event.seq;
        }
        if (printers && !relay.revokedAt)
          await notePrinters(
            tx,
            { orgId: relay.orgId, businessId: ctx.businessId, locationId: relay.locationId },
            stream!.printers,
            printers,
            receivedAt,
          );
        await tx
          .update(relayStreams)
          .set({
            lastSeq: last,
            lastBatchAt: receivedAt,
            ...(applied || quarantined ? { lastAppliedAt: receivedAt } : {}),
            clockOffsetMs,
            queuePending: queue.pending,
            queueOldestAt: queue.oldestAt ? new Date(queue.oldestAt) : null,
            ...(software ? { softwareVersion: software.version, software } : {}),
            ...(printers ? { printers, printersAt: receivedAt } : {}),
          })
          .where(eq(relayStreams.deviceId, relay.deviceId));
        // Printers (Devices > Printers): how what HQ asked for ended, then what it still wants. Not for a revoked Relay.
        const manages = printers !== undefined && !relay.revokedAt;
        if (manages && printerResults) await finishCommands(tx, relay.locationId, printerResults);
        const wanted = manages ? await waitingCommands(tx, relay.locationId) : undefined;
        // Drawers HQ asked to close, the same way. What this Relay closed came with its events above.
        const closes = closeResults !== undefined && !relay.revokedAt;
        if (closes) await finishCloses(tx, relay.locationId, closeResults);
        const toClose = closes ? await waitingCloses(tx, relay.locationId) : undefined;
        // Taps in HQ's kitchen pages, the same way.
        const cooks = kitchenResults !== undefined && !relay.revokedAt;
        if (cooks) await finishedByRelay(tx, relay.locationId, kitchenResults);
        const taps = cooks ? await waitingForRelay(tx, relay.locationId) : undefined;
        return {
          lastSeq: last,
          applied,
          skipped,
          quarantined,
          held: await heldCount(tx, relay.deviceId),
          receivedAt: receivedAt.toISOString(),
          ...(relay.revokedAt
            ? {}
            : { othersMark: await othersMark(tx, relay.locationId, relay.deviceId) }),
          ...(wanted ? { printerCommands: wanted } : {}),
          ...(toClose ? { closeCommands: toClose } : {}),
          ...(taps
            ? { kitchenCommands: taps, kitchenWatched: isWatched(stream!.kitchenWatchedAt) }
            : {}),
        };
      });
    },
  );

  app.get(
    '/relay/photos/:id',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: "A menu photo (small) or the receipt logo, for the Relay's tablets",
        params: z.object({ id: uuidSchema }),
        response: { 200: z.unknown(), ...errors },
      },
    },
    async (req, reply) => {
      const relay = req.relay!;
      const [p] = await withTenant(db, relay.orgId, (tx) =>
        tx
          .select({ type: photos.contentType, full: photos.full, thumb: photos.thumb })
          .from(photos)
          .innerJoin(locations, eq(locations.businessId, photos.businessId))
          .where(and(eq(photos.id, req.params.id), eq(locations.id, relay.locationId))),
      );
      if (!p) throw notFound('No such photo');
      return reply.type(p.type).send(p.thumb ?? p.full);
    },
  );
};
