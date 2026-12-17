import { schema } from '@tably/db/pg';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { expectPgError, ORG_A, ORG_B, resetDatabase } from './helpers';

// These tests connect as tably_app, the runtime role, which is subject to row-level security.
let db: Db;
let close: () => Promise<void>;
beforeAll(() => {
  const c = createDb(process.env.DATABASE_URL!);
  db = c.db;
  close = () => c.pool.end();
});
afterAll(() => close());
beforeEach(resetDatabase);

describe('row-level security', () => {
  it('connects as a role that cannot bypass RLS', async () => {
    const res = await db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(res.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('sees nothing without a tenant context', async () => {
    expect(await db.select().from(schema.organisations)).toEqual([]);
    expect(await db.select().from(schema.businesses)).toEqual([]);
    expect(await db.select().from(schema.accounts)).toEqual([]);
  });

  it('only sees the current organisation’s rows', async () => {
    await withTenant(db, ORG_A.ids.org, async (tx) => {
      const orgs = await tx.select().from(schema.organisations);
      expect(orgs.map((o) => o.name)).toEqual(['Alpha Group']);
      const businesses = await tx.select().from(schema.businesses);
      expect(businesses.map((b) => b.name)).toEqual(['Alpha Bistro']);
      const locations = await tx.select().from(schema.locations);
      expect(locations.map((l) => l.name)).toEqual(['Alpha High St']);
      const accounts = await tx.select().from(schema.accounts);
      expect(accounts.length).toBeGreaterThan(0);
      expect(new Set(accounts.map((a) => a.orgId))).toEqual(new Set([ORG_A.ids.org]));
    });
  });

  it('cannot read another organisation’s row even by id', async () => {
    const rows = await withTenant(db, ORG_A.ids.org, (tx) =>
      tx.select().from(schema.businesses).where(eq(schema.businesses.id, ORG_B.ids.business)),
    );
    expect(rows).toEqual([]);
  });

  it('cannot insert rows into another organisation', async () => {
    await expectPgError(
      withTenant(db, ORG_A.ids.org, (tx) =>
        tx
          .insert(schema.locations)
          .values({ orgId: ORG_B.ids.org, businessId: ORG_B.ids.business, name: 'Sneaky' }),
      ),
      /row-level security/,
    );
  });

  it('cannot update or delete another organisation’s rows', async () => {
    await withTenant(db, ORG_A.ids.org, async (tx) => {
      const updated = await tx
        .update(schema.businesses)
        .set({ name: 'Hijacked' })
        .where(eq(schema.businesses.id, ORG_B.ids.business))
        .returning();
      expect(updated).toEqual([]);
      const deleted = await tx
        .delete(schema.devices)
        .where(eq(schema.devices.id, ORG_B.ids.device))
        .returning();
      expect(deleted).toEqual([]);
    });
  });

  it('cannot move a row into another organisation', async () => {
    await expect(
      withTenant(db, ORG_A.ids.org, (tx) =>
        tx
          .update(schema.locations)
          .set({ orgId: ORG_B.ids.org })
          .where(eq(schema.locations.id, ORG_A.ids.location)),
      ),
    ).rejects.toThrow();
  });

  it('keeps the tenant setting local to the transaction', async () => {
    await withTenant(db, ORG_A.ids.org, async () => {});
    expect(await db.select().from(schema.businesses)).toEqual([]);
  });

  it('auth lookup functions only return the requested user’s memberships', async () => {
    const res = await db.execute<{ org_id: string }>(
      sql`select * from auth_user_memberships(${ORG_A.ids.ownerUser})`,
    );
    expect(res.rows.map((r) => r.org_id)).toEqual([ORG_A.ids.org]);
  });
});
