import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { schema } from './pg';
import { TENANT_TABLES } from './pg/schema';

const tables = (Object.values(schema) as unknown[]).filter((v): v is PgTable => is(v, PgTable));
const byName = new Map(tables.map((t) => [getTableConfig(t).name, getTableConfig(t)]));

// Global identity tables hold no tenant data and have no org_id (relay_pairing_requests: a Relay before
// it belongs to anyone; plans: what Tably sells, the same for everyone;
// processor_events: the payment processor's webhooks, before the organisation is known).
const GLOBAL_TABLES = new Set([
  'users',
  'sessions',
  'organisations',
  'relay_pairing_requests',
  'plans',
  'processor_events',
]);

describe('tenancy conventions', () => {
  it('every table is either global or listed in TENANT_TABLES', () => {
    expect([...byName.keys()].sort()).toEqual([...GLOBAL_TABLES, ...TENANT_TABLES].sort());
  });

  it('every tenant-owned table has a NOT NULL org_id', () => {
    for (const [name, cfg] of byName) {
      if (GLOBAL_TABLES.has(name)) continue;
      const col = cfg.columns.find((c) => c.name === 'org_id');
      expect(col, `${name}.org_id`).toBeDefined();
      expect(col!.notNull, `${name}.org_id not null`).toBe(true);
    }
  });

  it('TENANT_TABLES lists exactly the tenant-owned tables', () => {
    const expected = [...byName.keys()].filter((n) => !GLOBAL_TABLES.has(n)).sort();
    expect([...TENANT_TABLES].sort()).toEqual(expected);
  });

  it('the RLS migration enables, forces and polices every tenant table', () => {
    const dir = new URL('../migrations/pg/', import.meta.url);
    const sql = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => readFileSync(new URL(f, dir), 'utf8'))
      .join('\n');
    for (const table of TENANT_TABLES) {
      const covered =
        sql.includes(`'${table}'`) ||
        sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`) ||
        sql.includes(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      expect(covered, `${table} has RLS enabled and forced`).toBe(true);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE POLICY tenant_isolation ON organisations');
  });
});
