import { schema } from '@tably/db/pg';
import { approvalsOf } from '@tably/domain';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config';
import { withTenant, type Db } from '../db';
import { AppError, forbidden, unauthorized } from '../errors';
import type { AccessClaims } from './claims';
import { burnVerifyTime, hashSecret, randomToken, sha256, verifySecret } from './crypto';

const { memberships, roles, sessions, timeEntries, users } = schema;

type MembershipRow = {
  membership_id: string;
  org_id: string;
  org_name: string;
  business_id: string | null;
  location_id: string | null;
  role_key: string;
  role_name: string;
  permissions: string[];
};

export class AuthService {
  constructor(
    private readonly app: FastifyInstance,
    private readonly db: Db,
    private readonly config: Config,
  ) {}

  /** All active memberships of a user, across organisations (SECURITY DEFINER lookup). */
  private async membershipsOf(userId: string): Promise<MembershipRow[]> {
    const result = await this.db.execute<MembershipRow>(
      sql`select * from auth_user_memberships(${userId})`,
    );
    return result.rows;
  }

  private pickMembership(rows: MembershipRow[], orgId: string | undefined): MembershipRow {
    if (rows.length === 0)
      throw forbidden('This account has no active memberships', 'NO_MEMBERSHIP');
    const inOrg = orgId
      ? rows.filter((r) => r.org_id === orgId)
      : rows.filter((r) => r.org_id === rows[0]!.org_id);
    if (inOrg.length === 0) throw forbidden('Not a member of that organisation', 'NOT_A_MEMBER');
    // Prefer the broadest scope: org-wide, then business-wide, then location.
    const rank = (r: MembershipRow) =>
      r.business_id === null ? 0 : r.location_id === null ? 1 : 2;
    return [...inOrg].sort((a, b) => rank(a) - rank(b))[0]!;
  }

  private signAccess(claims: AccessClaims, ttlSeconds: number): string {
    return this.app.jwt.sign(claims, { expiresIn: ttlSeconds });
  }

  /**
   * A new session and its tokens. `epoch` is the person's session epoch when they proved who they are: the row is
   * locked against a password change, and a change made since then refuses the session.
   */
  private async issueUserTokens(
    { id: userId, sessionEpoch: epoch }: Pick<typeof users.$inferSelect, 'id' | 'sessionEpoch'>,
    rows: MembershipRow[],
    m: MembershipRow,
    userAgent?: string,
  ) {
    const refreshToken = randomToken();
    const expiresAt = new Date(Date.now() + this.config.refreshTokenTtlDays * 86_400_000);
    const [session] = await this.db.transaction(async (tx) => {
      const [now] = await tx
        .select({ epoch: users.sessionEpoch })
        .from(users)
        .where(eq(users.id, userId))
        .for('share');
      if (now?.epoch !== epoch)
        throw unauthorized('Your password was changed: sign in again', 'SESSION_ENDED');
      return tx
        .insert(sessions)
        .values({
          userId,
          orgId: m.org_id,
          refreshTokenHash: sha256(refreshToken),
          expiresAt,
          userAgent: userAgent?.slice(0, 500) ?? null,
        })
        .returning({ id: sessions.id });
    });

    const orgIds = [...new Set(rows.map((r) => r.org_id))];
    const organisations = orgIds.map((id) => {
      const best = this.pickMembership(rows, id);
      return { orgId: id, orgName: best.org_name, role: best.role_key };
    });

    return {
      sessionId: session!.id,
      tokens: {
        accessToken: this.signAccess(
          {
            sub: userId,
            typ: 'user',
            org: m.org_id,
            mid: m.membership_id,
            bid: m.business_id,
            lid: m.location_id,
            role: m.role_key,
            perms: m.permissions,
            ep: epoch,
          },
          this.config.accessTokenTtlSeconds,
        ),
        accessTokenExpiresIn: this.config.accessTokenTtlSeconds,
        refreshToken,
        orgId: m.org_id,
        organisations,
      },
    };
  }

  /** Move a signed-in user to another organisation they belong to (new tokens, new session). */
  async switchOrg(userId: string, orgId: string, userAgent?: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user?.isActive) throw unauthorized('Account disabled', 'INVALID_CREDENTIALS');
    const rows = await this.membershipsOf(user.id);
    const m = this.pickMembership(rows, orgId);
    return (await this.issueUserTokens(user, rows, m, userAgent)).tokens;
  }

  /**
   * Change your own HQ password. Every session of yours ends (raising the epoch ends their access tokens too) and a
   * new one starts for the browser that asked. A wrong current password is 403, as the session itself is fine.
   */
  async changePassword(
    who: { userId: string; orgId: string },
    currentPassword: string,
    newPassword: string,
    userAgent?: string,
  ) {
    const [found] = await this.db.select().from(users).where(eq(users.id, who.userId));
    if (!found?.passwordHash || !(await verifySecret(found.passwordHash, currentPassword)))
      throw forbidden('Your current password is not right', 'WRONG_PASSWORD');
    if (currentPassword === newPassword)
      throw new AppError(400, 'SAME_PASSWORD', 'Choose a password you are not using now');
    const passwordHash = await hashSecret(newPassword);
    const user = await this.db.transaction(async (tx) => {
      const [changed] = await tx
        .update(users)
        .set({ passwordHash, sessionEpoch: sql`${users.sessionEpoch} + 1` })
        // Two changes at once: the second one checked a password that is no longer the current one.
        .where(and(eq(users.id, found.id), eq(users.passwordHash, found.passwordHash!)))
        .returning();
      if (!changed) throw forbidden('Your current password is not right', 'WRONG_PASSWORD');
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, found.id), isNull(sessions.revokedAt)));
      return changed;
    });
    const rows = await this.membershipsOf(user.id);
    const m = this.pickMembership(rows, who.orgId);
    return (await this.issueUserTokens(user, rows, m, userAgent)).tokens;
  }

  async login(email: string, password: string, orgId: string | undefined, userAgent?: string) {
    const [user] = await this.db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
      .limit(1);
    if (!user || !user.passwordHash || !user.isActive) {
      await burnVerifyTime();
      throw unauthorized('Incorrect email or password', 'INVALID_CREDENTIALS');
    }
    if (!(await verifySecret(user.passwordHash, password))) {
      throw unauthorized('Incorrect email or password', 'INVALID_CREDENTIALS');
    }
    const rows = await this.membershipsOf(user.id);
    const m = this.pickMembership(rows, orgId);
    return (await this.issueUserTokens(user, rows, m, userAgent)).tokens;
  }

  /** Rotate a refresh token. Reusing an already-rotated token revokes every session of that user. */
  async refresh(refreshToken: string, userAgent?: string) {
    const [session] = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.refreshTokenHash, sha256(refreshToken)))
      .limit(1);
    if (!session) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    // Ended by signing out or a password change, never replaced: old, but nobody stole it.
    if (session.revokedAt && !session.replacedById)
      throw unauthorized('This session has ended: sign in again', 'INVALID_REFRESH_TOKEN');
    if (session.revokedAt) {
      await this.db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, session.userId), isNull(sessions.revokedAt)));
      throw unauthorized('Refresh token was already used', 'REFRESH_TOKEN_REUSED');
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      throw unauthorized('Refresh token expired', 'INVALID_REFRESH_TOKEN');
    }

    const [user] = await this.db.select().from(users).where(eq(users.id, session.userId)).limit(1);
    if (!user?.isActive) throw unauthorized('Account disabled', 'INVALID_REFRESH_TOKEN');
    const rows = await this.membershipsOf(user.id);
    const m = this.pickMembership(rows, session.orgId);

    const { sessionId, tokens } = await this.issueUserTokens(user, rows, m, userAgent);
    const revoked = await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), replacedById: sessionId })
      .where(and(eq(sessions.id, session.id), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    if (revoked.length === 0) {
      // Lost a race with a concurrent refresh of the same token: treat as reuse.
      await this.db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(eq(sessions.id, sessionId));
      throw unauthorized('Refresh token was already used', 'REFRESH_TOKEN_REUSED');
    }
    return tokens;
  }

  async logout(refreshToken: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.refreshTokenHash, sha256(refreshToken)), isNull(sessions.revokedAt)));
  }

  /** Staff who can sign in with a PIN on this device's location. */
  async staffForDevice(device: { orgId: string; businessId: string; locationId: string }) {
    const rows = await withTenant(this.db, device.orgId, (tx) =>
      tx
        .select({
          membershipId: memberships.id,
          displayName: users.displayName,
          role: roles.key,
          roleName: roles.name,
          permissions: roles.permissions,
          onShift: sql<boolean>`${timeEntries.id} is not null`,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        // At most one open entry a person (unique index).
        .leftJoin(
          timeEntries,
          and(
            eq(timeEntries.membershipId, memberships.id),
            eq(timeEntries.locationId, device.locationId),
            isNull(timeEntries.clockedOutAt),
          ),
        )
        .where(
          and(
            eq(memberships.isActive, true),
            eq(users.isActive, true),
            sql`${memberships.pinHash} is not null`,
            scopeCovers(device),
          ),
        )
        .orderBy(users.displayName),
    );
    return rows.map(({ permissions, ...r }) => ({
      ...r,
      canApprove: permissions.includes('orders:void'),
      approves: approvalsOf(permissions),
    }));
  }

  /** Staff with a PIN at a location who hold a permission: who can approve something there. */
  async approversFor(
    place: { orgId: string; businessId: string; locationId: string },
    permission: string,
  ) {
    return withTenant(this.db, place.orgId, (tx) =>
      tx
        .select({ membershipId: memberships.id, displayName: users.displayName })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        .where(
          and(
            eq(memberships.isActive, true),
            eq(users.isActive, true),
            sql`${memberships.pinHash} is not null`,
            sql`${roles.permissions} @> array[${permission}]::text[]`,
            scopeCovers(place),
          ),
        )
        .orderBy(users.displayName),
    );
  }

  /**
   * Check a staff PIN at a device's location, counting failures (5 wrong locks it for 15 minutes).
   * Runs in its own transaction so a failed attempt is recorded even when the caller then fails.
   */
  private async checkPin(
    device: { orgId: string; businessId: string; locationId: string },
    membershipId: string,
    pin: string,
  ) {
    const outcome = await withTenant(this.db, device.orgId, async (tx) => {
      const [row] = await tx
        .select({
          membership: memberships,
          displayName: users.displayName,
          userActive: users.isActive,
          roleKey: roles.key,
          permissions: roles.permissions,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        .where(and(eq(memberships.id, membershipId), scopeCovers(device)))
        .for('update', { of: memberships })
        .limit(1);

      if (!row || !row.membership.pinHash || !row.membership.isActive || !row.userActive) {
        await burnVerifyTime();
        return { ok: false as const, error: unauthorized('Incorrect PIN', 'INVALID_PIN') };
      }
      const m = row.membership;
      if (m.pinLockedUntil && m.pinLockedUntil.getTime() > Date.now()) {
        return {
          ok: false as const,
          error: new AppError(
            423,
            'PIN_LOCKED',
            'Too many attempts. Ask a manager or try again later.',
            {
              lockedUntil: m.pinLockedUntil.toISOString(),
            },
          ),
        };
      }
      if (!(await verifySecret(m.pinHash!, pin))) {
        const attempts = m.failedPinAttempts + 1;
        const lock = attempts >= this.config.maxPinAttempts;
        await tx
          .update(memberships)
          .set({
            failedPinAttempts: lock ? 0 : attempts,
            pinLockedUntil: lock
              ? new Date(Date.now() + this.config.pinLockMinutes * 60_000)
              : m.pinLockedUntil,
          })
          .where(eq(memberships.id, m.id));
        return { ok: false as const, error: unauthorized('Incorrect PIN', 'INVALID_PIN') };
      }
      if (m.failedPinAttempts > 0 || m.pinLockedUntil) {
        await tx
          .update(memberships)
          .set({ failedPinAttempts: 0, pinLockedUntil: null })
          .where(eq(memberships.id, m.id));
      }
      return { ok: true as const, row };
    });
    if (!outcome.ok) throw outcome.error;
    return outcome.row;
  }

  /**
   * A manager approving something on a terminal: their PIN at this location, and the permission.
   * Returns who approved, for the record.
   */
  async approve(
    device: { orgId: string; businessId: string; locationId: string },
    membershipId: string,
    pin: string,
    permission: string,
  ): Promise<{ membershipId: string; userId: string; displayName: string }> {
    // The person asking is signed in: a wrong manager PIN is a refusal (403), not a lost session (401).
    const row = await this.checkPin(device, membershipId, pin).catch((e: unknown) => {
      if (e instanceof AppError && e.statusCode === 401)
        throw new AppError(403, e.code, e.message, e.details);
      throw e;
    });
    if (!row.permissions.includes(permission))
      throw new AppError(
        403,
        'NOT_AN_APPROVER',
        `${row.displayName} cannot approve this (needs ${permission})`,
      );
    return {
      membershipId: row.membership.id,
      userId: row.membership.userId,
      displayName: row.displayName,
    };
  }

  async pinLogin(
    device: { deviceId: string; orgId: string; businessId: string; locationId: string },
    membershipId: string,
    pin: string,
  ) {
    const row = await this.checkPin(device, membershipId, pin);
    return {
      accessToken: this.signAccess(
        {
          sub: row.membership.userId,
          typ: 'staff',
          org: device.orgId,
          mid: row.membership.id,
          bid: device.businessId,
          lid: device.locationId,
          role: row.roleKey,
          perms: row.permissions,
          did: device.deviceId,
        },
        this.config.staffTokenTtlSeconds,
      ),
      accessTokenExpiresIn: this.config.staffTokenTtlSeconds,
      membershipId: row.membership.id,
      displayName: row.displayName,
    };
  }
}

/** A membership applies at a location if it is for that location, its business, or the whole org. */
function scopeCovers(device: { businessId: string; locationId: string }) {
  return sql`(${memberships.locationId} = ${device.locationId}
    or (${memberships.locationId} is null and (${memberships.businessId} is null or ${memberships.businessId} = ${device.businessId})))`;
}
