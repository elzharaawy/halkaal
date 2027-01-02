import { newId } from '@tably/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

let acct: Record<string, string>;

/** A manual entry (all under $500, so it posts at once): debit one account, credit another. */
async function journal(
  entryDate: string,
  debit: string,
  credit: string,
  amountMinor: number,
  locationId: string | null = loc,
) {
  await ok(
    await api('POST', `/businesses/${biz}/manual-entries`, owner, {
      entryDate,
      description: `Test ${debit}/${credit}`,
      locationId,
      submit: true,
      lines: [
        { accountId: acct[debit], debitMinor: amountMinor, creditMinor: 0 },
        { accountId: acct[credit], debitMinor: 0, creditMinor: amountMinor },
      ],
    }),
    201,
  );
}

type Section = {
  key: string;
  rows: { key: string; label: string; amountsMinor: number[] }[];
  totalMinor: number[];
};
const section = (r: { sections: Section[] }, key: string) => r.sections.find((s) => s.key === key)!;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { accounts } = await ok(await api('GET', `/businesses/${biz}/accounts`, owner));
  acct = Object.fromEntries(
    (accounts as { code: string; id: string }[]).map((a) => [a.code, a.id]),
  );
  await journal('2026-10-05', '6300', '2300', 10_000); // October supplies, on credit
  await journal('2026-11-10', '1100', '4000', 40_000); // November food sales banked
  await journal('2026-11-15', '6300', '1100', 15_000, null); // November supplies, whole business
});

describe('profit and loss', () => {
  it('compares a month with the month before', async () => {
    const pnl = await ok(
      await api('GET', `/businesses/${biz}/profit-loss?from=2026-11-01&to=2026-11-30`, owner),
    );
    expect(pnl.columns.map((c: { label: string }) => c.label)).toEqual(['Nov 2026', 'Oct 2026']);
    expect(pnl.revenueMinor).toEqual([40_000, 0]);
    expect(section(pnl, 'operating_expenses').rows).toEqual([
      expect.objectContaining({ label: 'Cleaning and supplies', amountsMinor: [-15_000, -10_000] }),
    ]);
    expect(pnl.grossProfitMinor).toEqual([40_000, 0]);
    expect(pnl.netProfitMinor).toEqual([25_000, -10_000]);

    const year = await ok(
      await api(
        'GET',
        `/businesses/${biz}/profit-loss?from=2026-11-01&to=2026-11-30&compare=year&locationId=${loc}`,
        owner,
      ),
    );
    expect(year.columns.map((c: { label: string }) => c.label)).toEqual(['Nov 2026', 'Nov 2025']);
    // The whole-business entry is not the location's.
    expect(year.netProfitMinor).toEqual([40_000, 0]);
  });

  it('splits by location, with whole-business entries apart and a total', async () => {
    const pnl = await ok(
      await api(
        'GET',
        `/businesses/${biz}/profit-loss?from=2026-11-01&to=2026-11-30&by=location`,
        owner,
      ),
    );
    expect(pnl.columns.map((c: { label: string }) => c.label)).toEqual([
      ORG_A.locationName,
      'Whole business',
      'Total',
    ]);
    expect(pnl.netProfitMinor).toEqual([40_000, -15_000, 25_000]);
  });

  it('refuses a span that ends before it starts', async () => {
    const res = await api(
      'GET',
      `/businesses/${biz}/profit-loss?from=2026-11-30&to=2026-11-01`,
      owner,
    );
    expect(res.statusCode).toBe(400);
  });
});

describe('access to the statements', () => {
  it('needs finance:view and the whole business', async () => {
    const paths = [
      `/businesses/${biz}/profit-loss?from=2026-11-01&to=2026-11-30`,
      `/businesses/${biz}/balance-sheet?asOf=2026-11-30`,
    ];
    const member = async (roleKey: string, email: string, locationId?: string) => {
      await ok(
        await api('POST', '/staff', owner, {
          displayName: email,
          roleKey,
          email,
          password: 'member-password-1',
          ...(locationId ? { locationId } : {}),
        }),
        201,
      );
      return loginAs(ctx.app, email, 'member-password-1');
    };
    const bookkeeper = await member('bookkeeper', 'books@alpha.test');
    const manager = await member('manager', 'mgr@alpha.test');
    const local = await member('bookkeeper', 'local@alpha.test', loc);
    for (const path of paths) {
      await ok(await api('GET', path, bookkeeper));
      const denied = await api('GET', path, manager);
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('MISSING_PERMISSION');
      const scoped = await api('GET', path, local);
      expect(scoped.statusCode).toBe(403);
      expect(scoped.json().error.code).toBe('OUT_OF_SCOPE');
    }
  });
});

describe('balance sheet', () => {
  it('balances, with the year result as equity from the fiscal year start', async () => {
    const bs = await ok(
      await api(
        'GET',
        `/businesses/${biz}/balance-sheet?asOf=2026-11-30&compareTo=2026-10-31`,
        owner,
      ),
    );
    expect(bs.columns.map((c: { label: string }) => c.label)).toEqual([
      'Nov 30, 2026',
      'Oct 31, 2026',
    ]);
    expect(bs.balanced).toEqual([true, true]);
    expect(bs.totalAssetsMinor).toEqual([25_000, 0]);
    expect(bs.totalLiabilitiesMinor).toEqual([10_000, 10_000]);
    expect(section(bs, 'equity').rows).toEqual([
      expect.objectContaining({ label: 'Current year result', amountsMinor: [15_000, -10_000] }),
    ]);

    // A fiscal year starting in November moves October into the earlier years.
    const patched = await ok(
      await api('PATCH', `/businesses/${biz}`, owner, { fiscalYearStartMonth: 11 }),
    );
    expect(patched.fiscalYearStartMonth).toBe(11);
    const fy = await ok(
      await api('GET', `/businesses/${biz}/balance-sheet?asOf=2026-11-30`, owner),
    );
    expect(fy.fiscalYearStartMonth).toBe(11);
    expect(section(fy, 'equity').rows.map((r) => [r.label, r.amountsMinor[0]])).toEqual([
      ['Retained earnings', -10_000],
      ['Current year result', 25_000],
    ]);
    expect(fy.balanced).toEqual([true]);

    const bad = await api('PATCH', `/businesses/${biz}`, owner, { fiscalYearStartMonth: 13 });
    expect(bad.statusCode).toBe(400);
  });
});

describe('head office', () => {
  it('is one per business and refuses tables, orders, drawers, devices, stock and purchase orders', async () => {
    const office = await ok(
      await api('POST', '/locations', owner, {
        businessId: biz,
        name: 'Head office',
        timezone: 'America/New_York',
        kind: 'head_office',
      }),
      201,
    );
    expect(office.kind).toBe('head_office');
    const second = await api('POST', '/locations', owner, {
      businessId: biz,
      name: 'Another office',
      kind: 'head_office',
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('HEAD_OFFICE_EXISTS');

    const refused = async (res: Awaited<ReturnType<typeof api>>) => {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().error.code).toBe('HEAD_OFFICE');
    };
    await refused(
      await api('POST', `/locations/${office.id}/purchase-orders`, owner, {
        supplierId: newId(),
        lines: [
          { stockItemId: newId(), unitId: newId(), orderedMilli: 1_000, unitPriceMinor: 100 },
        ],
      }),
    );
    await refused(await api('POST', `/locations/${office.id}/tables`, owner, { name: 'T1' }));
    await refused(
      await api('POST', '/orders', owner, { locationId: office.id, type: 'takeaway', covers: 1 }),
    );
    await refused(
      await api('POST', `/locations/${office.id}/shifts`, owner, { openingFloatMinor: 0 }),
    );
    await refused(
      await api('POST', '/devices/pairing-codes', owner, {
        locationId: office.id,
        name: 'Till',
        kind: 'terminal',
      }),
    );
    await refused(
      await api('POST', `/locations/${office.id}/stock-counts`, owner, { kind: 'first' }),
    );

    // Overheads still post there.
    await journal('2026-11-20', '6300', '1100', 5_000, office.id);
    const pnl = await ok(
      await api(
        'GET',
        `/businesses/${biz}/profit-loss?from=2026-11-01&to=2026-11-30&by=location`,
        owner,
      ),
    );
    const col = pnl.columns.findIndex((c: { label: string }) => c.label === 'Head office');
    expect(pnl.netProfitMinor[col]).toBe(-5_000);
  });
});
