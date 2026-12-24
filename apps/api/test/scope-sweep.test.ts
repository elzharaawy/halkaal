import { randomUUID } from 'node:crypto';
import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

// A sweep over every route the API documents (review of slice 9): a route that names a business or a location in
// its path must never answer another organisation's (row-level security backs this up), and a manager scoped to one
// location must never get an answer about another location of the same business (that check is the application's
// alone). Bodies and queries are filled from the OpenAPI schemas, so most requests get past validation and reach the
// route's own checks; the test also asserts that enough of them do.

type Schema = {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minItems?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  pattern?: string;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  default?: unknown;
};
type Operation = {
  parameters?: { in: string; name: string; required?: boolean; schema?: Schema }[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
};
type Target = { business: string; location: string };

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let paths: Record<string, Record<string, Operation>>;
beforeAll(async () => {
  ctx = await createTestApp();
  await resetDatabase();
  paths = (await ctx.app.inject({ url: '/api/v1/docs/json' })).json().paths;
});
afterAll(() => ctx.app.close());

const DAY = '2026-12-01';

function sample(s: Schema | undefined, name: string, t: Target): unknown {
  if (!s) return undefined;
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  const pick = s.anyOf ?? s.oneOf;
  if (pick?.length) return sample(pick.find((x) => x.type !== 'null') ?? pick[0], name, t);
  if (s.allOf?.length) return sample(Object.assign({}, ...s.allOf), name, t);
  const type = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  if (type === 'object' || s.properties) {
    const out: Record<string, unknown> = {};
    for (const key of s.required ?? []) out[key] = sample(s.properties?.[key], key, t);
    return out;
  }
  if (type === 'array') {
    const n = Math.max(1, s.minItems ?? 0);
    return Array.from({ length: n }, () => sample(s.items, name, t));
  }
  if (type === 'integer' || type === 'number') {
    const min = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1);
    return Math.max(min, 1);
  }
  if (type === 'boolean') return false;
  if (type === 'string') {
    if (s.format === 'uuid') {
      if (/business/i.test(name)) return t.business;
      if (/location/i.test(name)) return t.location;
      return randomUUID();
    }
    if (s.format === 'date') return DAY;
    if (s.format === 'date-time') return `${DAY}T12:00:00.000Z`;
    if (s.format === 'email') return 'sweep@example.test';
    if (/^(from|to|asOf|compareTo|day|date|startsOn|endsOn|weekOf|validFrom)$/.test(name))
      return DAY;
    return 'x'.repeat(Math.max(1, s.minLength ?? 1));
  }
  return undefined;
}

function urlFor(path: string, op: Operation, t: Target): string {
  let url = path.replace(/\{(\w+)\}/g, (_, p: string) => {
    if (p === 'businessId' || (p === 'id' && path.startsWith('/api/v1/businesses/{id}')))
      return t.business;
    if (p === 'locationId' || (p === 'id' && path.startsWith('/api/v1/locations/{id}')))
      return t.location;
    if (p === 'slug' || p === 'key' || p === 'token' || p === 'kind') return 'x';
    return randomUUID();
  });
  const query = new URLSearchParams();
  for (const p of op.parameters ?? [])
    if (p.in === 'query' && p.required) query.set(p.name, String(sample(p.schema, p.name, t)));
  if ([...query].length) url += `?${query}`;
  return url;
}

const scoped = (path: string) =>
  /\{(businessId|locationId)\}/.test(path) ||
  /^\/api\/v1\/(businesses|locations)\/\{id\}/.test(path);

async function sweep(token: string, t: Target, only: (path: string) => boolean) {
  const leaks: string[] = [];
  let reached = 0;
  let total = 0;
  for (const [path, ops] of Object.entries(paths)) {
    if (!only(path)) continue;
    for (const [method, op] of Object.entries(ops)) {
      total++;
      const body = op.requestBody?.content?.['application/json']?.schema;
      const res = await ctx.app.inject({
        method: method.toUpperCase() as 'GET',
        url: urlFor(path, op, t),
        headers: bearer(token),
        ...(body ? { payload: sample(body, 'body', t) as object } : {}),
      });
      if (res.statusCode < 300)
        leaks.push(`${method.toUpperCase()} ${path} ${res.statusCode} ${res.body.slice(0, 300)}`);
      if (res.statusCode !== 400) reached++;
    }
  }
  return { leaks, reached, total };
}

describe('scope sweep over every documented route (review)', () => {
  it("never answers about another organisation's business or location", async () => {
    const owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    const r = await sweep(
      owner,
      { business: ORG_B.ids.business, location: ORG_B.ids.location },
      scoped,
    );
    expect(r.leaks).toEqual([]);
    expect(r.total).toBeGreaterThan(100);
    expect(r.reached / r.total).toBeGreaterThan(0.75);
  });

  it('never answers a location-scoped manager about another location of the business', async () => {
    const owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    const other = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/locations',
      headers: bearer(owner),
      payload: {
        businessId: ORG_A.ids.business,
        name: 'Sweep Other',
        timezone: 'America/New_York',
      },
    });
    expect(other.statusCode, other.body).toBe(201);
    const staff = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: bearer(owner),
      payload: {
        displayName: 'Lou Local',
        roleKey: 'manager',
        email: 'lou@alpha.test',
        password: 'member-password-1',
        locationId: ORG_A.ids.location,
      },
    });
    expect(staff.statusCode, staff.body).toBe(201);
    const manager = await loginAs(ctx.app, 'lou@alpha.test', 'member-password-1');
    const r = await sweep(
      manager,
      { business: ORG_A.ids.business, location: other.json().id },
      (path) => /\{locationId\}/.test(path) || /^\/api\/v1\/locations\/\{id\}/.test(path),
    );
    expect(r.leaks).toEqual([]);
    expect(r.total).toBeGreaterThan(45);
  });

  it('answers a member without permissions only what any signed-in person may see', async () => {
    const owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    const staff = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: bearer(owner),
      payload: {
        displayName: 'Pat Plain',
        roleKey: 'staff',
        email: 'pat@alpha.test',
        password: 'member-password-1',
      },
    });
    expect(staff.statusCode, staff.body).toBe(201);
    // A role with no permission at all: every answer left is one any signed-in member gets.
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    await db
      .update(schema.roles)
      .set({ permissions: [] })
      .where(eq(schema.roles.id, ORG_A.ids.roles.staff));
    await pool.end();
    const plain = await loginAs(ctx.app, 'pat@alpha.test', 'member-password-1');
    const r = await sweep(
      plain,
      { business: ORG_A.ids.business, location: ORG_A.ids.location },
      (path) =>
        !/^\/api\/v1\/(auth|public|fake-processor|health|docs|relay\/|kds|terminal|devices\/pair|billing\/webhook)/.test(
          path,
        ),
    );
    // Everything here is the member's own, or what HQ's shell needs to draw (names of the business and its
    // locations, the plan, the Relay card); none of it is a report, money, pay or a guest's details.
    expect(r.leaks.map((l) => l.split(' ').slice(0, 2).join(' ')).sort()).toEqual(
      [
        'GET /api/v1/me',
        'GET /api/v1/businesses',
        'GET /api/v1/locations',
        'GET /api/v1/me/report-favourites',
        'GET /api/v1/me/page-favourites',
        // Every count is null without its permission (hq-shell.test.ts).
        'GET /api/v1/me/nav-counts',
        // Likewise each part of the dashboard (dashboard.test.ts).
        'GET /api/v1/businesses/{businessId}/dashboard',
        'GET /api/v1/businesses/{businessId}/report-schedules',
        // Names, time zone and logo.
        'GET /api/v1/businesses/{businessId}/report-header',
        'GET /api/v1/businesses/{businessId}/leave-policies',
        'GET /api/v1/locations/{locationId}/leave',
        'GET /api/v1/plans',
        'GET /api/v1/me/subscription',
        'GET /api/v1/relays/status',
        // Your own name.
        'PATCH /api/v1/me',
      ].sort(),
    );
  });
});
