import { schema } from '@tably/db/sqlite';
import {
  RELAY_CONSOLE_PERMISSION,
  type Approval,
  type RelayConsoleSession,
  type RelayIdentity,
  type RelaySnapshot,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { argon2Verify } from 'hash-wasm';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { EventApprover } from '@tably/pos-core';
import { eventTime, MAX_BACKDATE_MS, OCCURRED_AT_HEADER } from './event-time';
import type { HqData } from './hq-data';
import { getMeta, setMeta } from './meta';
import type { Store } from './store';

/** An error the Relay answers with, in the API's shape: `{ error: { code, message, details? } }`. */
export class RelayError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const DEVICE_TOKEN_HEADER = 'x-device-token';

/** The location this Relay runs, with the HQ data it runs it on. */
export interface Venue {
  identity: RelayIdentity;
  snapshot: RelaySnapshot;
}

export interface DeviceContext {
  deviceId: string;
  name: string;
  kind: 'terminal' | 'kds';
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The tablet or kitchen screen that sent it, once the device hook checked its token. */
    relayDevice?: DeviceContext;
    /** The approval came sealed: a manager's PIN given while the tablet was cut off (`approval-key.ts`). */
    sealedApproval?: { membershipId: string; commandId: string; opened: boolean };
  }
}

const CONSOLE_COOKIE = 'tably_console';
const CONSOLE_TTL_SECONDS = 15 * 60;
/** Stands in for a device id when the console checks a PIN (lockout events name it). */
export const CONSOLE_DEVICE = 'relay-console';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Console routes answer the venue PC itself only. */
export function consoleOnly(req: FastifyRequest) {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? ''))
    throw new RelayError(403, 'CONSOLE_ONLY', 'Open the Relay console on the venue PC');
}

function cookieOf(req: FastifyRequest, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** httpOnly, same-site only, for the console's /relay paths; Secure over HTTPS. */
export function consoleCookie(req: FastifyRequest, token: string | null): string {
  const secure = req.protocol === 'https' ? '; Secure' : '';
  return token
    ? `${CONSOLE_COOKIE}=${token}; Path=/relay; HttpOnly; SameSite=Strict; Max-Age=${CONSOLE_TTL_SECONDS}${secure}`
    : `${CONSOLE_COOKIE}=; Path=/relay; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

/** Tablet API calls that carry no device token: "am I on a Relay?" and pairing with a one-time code. */
const OPEN_ROUTES = new Set(['GET /api/v1/venue', 'POST /api/v1/devices/pair']);

/**
 * Plan §12: every tablet and kitchen-screen request to the Relay's API carries its device token, reads included
 * (menu, floor, kitchen board) and repeats answered from the command log. Staff tokens come on top of it.
 */
export function requireDevice(app: FastifyInstance, auth: RelayAuth) {
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/v1/')) return;
    const path = req.url.split('?')[0];
    if (OPEN_ROUTES.has(`${req.method} ${path}`)) return;
    await auth.device(req);
  });
}

/** Claims of a staff token issued on the Relay: the same shape as the cloud's, so the terminal reads both. */
export interface StaffClaims {
  sub: string;
  typ: 'staff';
  org: string;
  mid: string;
  bid: string;
  lid: string;
  role: string;
  perms: string[];
  did: string;
  /** When the HQ copy that checked the PIN was downloaded (EventActor.hqAt). */
  hq?: string | null;
  iat: number;
  exp: number;
}

/** What a tablet can queue while the Relay is out of reach: order changes, cash in and out, and the clock. */
const QUEUED_PATHS =
  /^\/api\/v1\/(orders(\/[^/]+(\/(lines(\/[^/]+(\/uncomp)?)?|send|cancel|comps|close))?)?|shifts\/[^/]+\/cash|terminal\/(clock-in|clock-out|break-start|break-end))$/;

/** What a queued change may still do under the token it was made with. */
const QUEUED_PERMISSIONS = new Set(['pos:use', 'payments:take', 'orders:change_others']);

const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 15;
export const STAFF_TOKEN_TTL_SECONDS = 15 * 60;

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

export class RelayAuth {
  private secret: Buffer | null = null;
  /** When each tablet last called the Relay, and who was signed in on it (for the console; in memory). */
  private readonly seen = new Map<string, { at: number; staffName: string | null }>();

  private touch(deviceId: string, staffName?: string | null) {
    const before = this.seen.get(deviceId);
    this.seen.set(deviceId, {
      at: Date.now(),
      staffName: staffName === undefined ? (before?.staffName ?? null) : staffName,
    });
  }

  /** Last call and signed-in person per tablet since the Relay started. */
  presence(): ReadonlyMap<string, { at: number; staffName: string | null }> {
    return this.seen;
  }

  constructor(
    private readonly store: Store,
    readonly hq: HqData,
    private readonly identity: () => RelayIdentity | null,
  ) {}

  /** The paired location and its HQ copy, or 503 while the Relay has neither. */
  venue(): Venue {
    const identity = this.identity();
    const snapshot = this.hq.snapshot;
    if (!identity || !snapshot)
      throw new RelayError(
        503,
        'RELAY_NOT_READY',
        'This Relay is not paired yet, or has not downloaded its HQ data',
      );
    return { identity, snapshot };
  }

  /**
   * A tablet or kitchen screen of this location: paired in HQ (from the copy) or on this Relay, and not revoked in HQ
   * since. Checked once per request by the device hook (`requireDevice`), then read from the request.
   */
  async device(req: FastifyRequest): Promise<DeviceContext> {
    if (req.relayDevice) return req.relayDevice;
    req.relayDevice = await this.findDevice(req);
    return req.relayDevice;
  }

  /**
   * HQ revoked it: refused here as well, also one paired on this Relay, whose own record of it stays (`tablets`). Known
   * from the copy, so offline and after a restart too. An older cloud does not say which: nobody is refused for that.
   */
  isRevoked(tokenHash: string): boolean {
    return this.venue().snapshot.revokedTokenHashes?.includes(tokenHash) ?? false;
  }

  private async findDevice(req: FastifyRequest): Promise<DeviceContext> {
    const { snapshot } = this.venue();
    const token = req.headers[DEVICE_TOKEN_HEADER];
    if (typeof token !== 'string' || !token)
      throw new RelayError(401, 'DEVICE_UNAUTHORIZED', 'Device token required');
    const hash = sha256(token);
    if (this.isRevoked(hash))
      throw new RelayError(401, 'DEVICE_REVOKED', 'This device was revoked in HQ');
    const fromHq = snapshot.devices.find((d) => d.tokenHash === hash);
    if (fromHq) {
      this.touch(fromHq.id);
      return { deviceId: fromHq.id, name: fromHq.name, kind: fromHq.kind };
    }
    const local = await this.store.read(async (db) => {
      const [row] = await db
        .select()
        .from(schema.tablets)
        .where(eq(schema.tablets.tokenHash, hash));
      if (row)
        await db
          .update(schema.tablets)
          .set({ lastSeenAt: new Date() })
          .where(eq(schema.tablets.id, row.id));
      return row;
    });
    if (local) {
      this.touch(local.id);
      return { deviceId: local.id, name: local.name, kind: local.kind };
    }
    throw new RelayError(401, 'DEVICE_UNAUTHORIZED', 'Unknown or revoked device');
  }

  private async key(): Promise<Buffer> {
    if (this.secret) return this.secret;
    const db = this.store.db;
    let value = await this.store.alone(() => getMeta(db, 'staff_token_secret'));
    if (!value) {
      value = randomBytes(32).toString('base64');
      await this.store.alone(() => setMeta(db, 'staff_token_secret', value!));
    }
    this.secret = Buffer.from(value, 'base64');
    return this.secret;
  }

  /** A 15-minute staff token (HS256 with the Relay's own secret, which never leaves it). */
  /** When the HQ copy in use was downloaded. */
  hqAt(): string | null {
    return this.hq.receivedAt;
  }

  async sign(claims: Omit<StaffClaims, 'iat' | 'exp' | 'typ'>): Promise<string> {
    const iat = Math.floor(Date.now() / 1000);
    const body: StaffClaims = { ...claims, typ: 'staff', iat, exp: iat + STAFF_TOKEN_TTL_SECONDS };
    const head = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(body))}`;
    return `${head}.${createHmac('sha256', await this.key())
      .update(head)
      .digest('base64url')}`;
  }

  /** The signed-in person (Bearer staff token issued by this Relay). */
  async staff(req: FastifyRequest): Promise<StaffClaims> {
    const { identity } = this.venue();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    const fail = () => new RelayError(401, 'UNAUTHORIZED', 'Sign in again');
    if (!token) throw fail();
    const [h, p, s] = token.split('.');
    if (!h || !p || !s) throw fail();
    const expected = createHmac('sha256', await this.key())
      .update(`${h}.${p}`)
      .digest();
    const given = Buffer.from(s, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw fail();
    let claims: StaffClaims;
    try {
      claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as StaffClaims;
    } catch {
      throw fail();
    }
    if (claims.typ !== 'staff' || claims.lid !== identity.locationId) throw fail();
    const expired = claims.exp * 1000 <= Date.now();
    if (expired && !this.madeInTime(req, claims)) throw fail();
    // A staff token works only on the tablet it was issued to (with that tablet's own token, §12).
    const device = await this.device(req);
    if (claims.did !== device.deviceId) throw fail();
    // Removed in HQ since sign-in (and the copy has caught up): the token stops working.
    const person = this.venue().snapshot.staff.find((m) => m.membershipId === claims.mid);
    if (!person) throw fail();
    // A change the tablet queued was theirs to make when they made it, also when their role changed since. It opens
    // everyday things only: what only a manager may do needs a PIN by then (a token kept on a tablet for days must
    // not open more than that).
    const queued = req.headers[OCCURRED_AT_HEADER] !== undefined;
    const then = expired || queued ? claims.perms.filter((p) => QUEUED_PERMISSIONS.has(p)) : [];
    if (expired) return { ...claims, perms: then };
    this.touch(claims.did, person.displayName);
    // What the role allows in the copy the Relay has now, not at sign-in: a right HQ took away stops at once.
    return {
      ...claims,
      role: person.roleKey,
      perms: [...new Set([...person.permissions, ...then])],
    };
  }

  /**
   * A change queued while this Relay was out of reach, sent with the token of whoever made it: the token has run out
   * since, but had not when they made it. The change is theirs, not whoever's is signed in when it arrives.
   */
  private madeInTime(req: FastifyRequest, claims: StaffClaims): boolean {
    if (req.headers[OCCURRED_AT_HEADER] === undefined) return false;
    if (!QUEUED_PATHS.test(req.url.split('?')[0] ?? '')) return false;
    if (Date.now() - claims.exp * 1000 > MAX_BACKDATE_MS) return false;
    const at = eventTime(req).at.getTime();
    // A minute either side: the tablet's clock is corrected only as well as the request is quick.
    return at >= claims.iat * 1000 - 60_000 && at <= claims.exp * 1000 + 60_000;
  }

  // ─── the Relay console (plan §12: a manager's PIN) ──────────────────────

  /** Who may sign in on the console: staff of the HQ copy with `devices:manage`. */
  consoleManagers(): { membershipId: string; displayName: string }[] {
    return this.venue()
      .snapshot.staff.filter((m) => m.permissions.includes(RELAY_CONSOLE_PERMISSION))
      .map((m) => ({ membershipId: m.membershipId, displayName: m.displayName }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  /** Check a manager's PIN (same lockout as tablets) and start a console session. */
  async consoleSignIn(membershipId: string, pin: string): Promise<{ token: string; name: string }> {
    const person = await this.checkPin(membershipId, pin, CONSOLE_DEVICE);
    if (!person.permissions.includes(RELAY_CONSOLE_PERMISSION))
      throw new RelayError(
        403,
        'NOT_A_MANAGER',
        `${person.displayName} cannot open the Relay console`,
      );
    return { token: await this.consoleToken(person.membershipId), name: person.displayName };
  }

  private async consoleToken(membershipId: string): Promise<string> {
    const iat = Math.floor(Date.now() / 1000);
    const body = { typ: 'console', mid: membershipId, iat, exp: iat + CONSOLE_TTL_SECONDS };
    const head = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(body))}`;
    return `${head}.${createHmac('sha256', await this.key())
      .update(head)
      .digest('base64url')}`;
  }

  /** The console session of this request, or null (never throws). */
  async consoleSession(req: FastifyRequest): Promise<RelayConsoleSession> {
    let ready = true;
    try {
      this.venue();
    } catch {
      ready = false;
    }
    if (!ready) return { required: false, signedIn: null };
    const token = cookieOf(req, CONSOLE_COOKIE);
    const [h, p, s] = token?.split('.') ?? [];
    if (!h || !p || !s) return { required: true, signedIn: null };
    const expected = createHmac('sha256', await this.key())
      .update(`${h}.${p}`)
      .digest();
    const given = Buffer.from(s, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return { required: true, signedIn: null };
    let body: { typ?: string; mid?: string; exp?: number };
    try {
      body = JSON.parse(Buffer.from(p, 'base64url').toString()) as typeof body;
    } catch {
      return { required: true, signedIn: null };
    }
    const person = this.venue().snapshot.staff.find((m) => m.membershipId === body.mid);
    if (
      body.typ !== 'console' ||
      !body.exp ||
      body.exp * 1000 <= Date.now() ||
      !person?.permissions.includes(RELAY_CONSOLE_PERMISSION)
    )
      return { required: true, signedIn: null };
    return {
      required: true,
      signedIn: { membershipId: person.membershipId, name: person.displayName },
    };
  }

  /**
   * A console request: from the venue PC itself, and once paired, by a signed-in manager (the session slides
   * on with each request; the console also signs out after 15 idle minutes).
   */
  async console(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    consoleOnly(req);
    const session = await this.consoleSession(req);
    if (!session.required) return;
    if (!session.signedIn)
      throw new RelayError(401, 'CONSOLE_SIGN_IN', 'A manager must sign in on the Relay console');
    reply.header(
      'set-cookie',
      consoleCookie(req, await this.consoleToken(session.signedIn.membershipId)),
    );
  }

  /** pos:use, the permission every terminal route needs. */
  async pos(req: FastifyRequest): Promise<StaffClaims> {
    const claims = await this.staff(req);
    if (!claims.perms.includes('pos:use'))
      throw new RelayError(403, 'MISSING_PERMISSION', 'Missing permission pos:use');
    return claims;
  }

  /** Payments, and cash from a guest paying what they owe. */
  takesPayments(claims: StaffClaims): void {
    if (!claims.perms.includes('payments:take'))
      throw new RelayError(403, 'MISSING_PERMISSION', 'Your role does not take payments');
  }

  /**
   * Check a PIN against the HQ copy, counting failures on the Relay (5 wrong locks it for 15 minutes).
   * Returns the person, or null when the PIN was wrong; throws PIN_LOCKED while locked.
   */
  async checkPin(
    membershipId: string,
    pin: string,
    deviceId: string,
  ): Promise<RelaySnapshot['staff'][number]> {
    const { snapshot, identity } = this.venue();
    const person = snapshot.staff.find((m) => m.membershipId === membershipId);
    const db = this.store.db;
    const { pinAttempts } = schema;
    const [attempts] = await this.store.read(() =>
      db.select().from(pinAttempts).where(eq(pinAttempts.membershipId, membershipId)),
    );
    if (attempts?.lockedUntil && attempts.lockedUntil.getTime() > Date.now())
      throw new RelayError(
        423,
        'PIN_LOCKED',
        'Too many attempts. Ask a manager or try again later.',
        {
          lockedUntil: attempts.lockedUntil.toISOString(),
        },
      );
    if (!person) throw new RelayError(401, 'INVALID_PIN', 'Incorrect PIN');
    if (!(await argon2Verify({ password: pin, hash: person.pinHash }))) {
      const failed = (attempts?.failed ?? 0) + 1;
      const lock = failed >= MAX_PIN_ATTEMPTS;
      const lockedUntil = lock ? new Date(Date.now() + PIN_LOCK_MINUTES * 60_000) : null;
      await this.store.write(
        identity,
        async (w) => {
          await w.db
            .insert(pinAttempts)
            .values({ membershipId, failed: lock ? 0 : failed, lockedUntil })
            .onConflictDoUpdate({
              target: pinAttempts.membershipId,
              set: { failed: lock ? 0 : failed, lockedUntil },
            });
          if (lockedUntil)
            w.emit({
              type: 'pin.locked',
              occurredAt: new Date().toISOString(),
              by: { membershipId: null, name: null, deviceId },
              membershipId,
              lockedUntil: lockedUntil.toISOString(),
            });
        },
        // Counted on the way to the request's own change: not that change.
        { command: false },
      );
      throw new RelayError(401, 'INVALID_PIN', 'Incorrect PIN');
    }
    if (attempts && (attempts.failed > 0 || attempts.lockedUntil))
      await this.store.read(() =>
        db.delete(pinAttempts).where(eq(pinAttempts.membershipId, membershipId)),
      );
    return person;
  }

  /**
   * Who may do something needing `permission`: the signed-in person, or a manager approving with their
   * PIN on this terminal (a wrong PIN is 403: the session is fine). Returns the approver's name.
   * `checkAlways`: the signed-in person may not settle this one, so the PIN counts although they have the permission.
   */
  async authorise(
    claims: StaffClaims,
    permission: string,
    approval: Approval | undefined,
    checkAlways = false,
  ): Promise<EventApprover | null> {
    if (claims.perms.includes(permission) && !checkAlways) return null;
    if (!approval)
      throw new RelayError(403, 'APPROVAL_REQUIRED', 'A manager must approve this with their PIN');
    const approver = await this.checkPin(approval.membershipId, approval.pin, claims.did).catch(
      (e: unknown) => {
        if (e instanceof RelayError && e.statusCode === 401)
          throw new RelayError(403, e.code, e.message, e.details);
        throw e;
      },
    );
    if (!approver.permissions.includes(permission))
      throw new RelayError(
        403,
        'NOT_AN_APPROVER',
        `${approver.displayName} cannot approve this (needs ${permission})`,
      );
    return {
      membershipId: approver.membershipId,
      name: approver.displayName,
      hqAt: this.hq.receivedAt,
    };
  }
}
