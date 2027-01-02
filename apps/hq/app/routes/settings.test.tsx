import type { Location, PageViewer, SecondCurrency } from '@tably/domain';
import { canOpenPage, hqPage } from '@tably/domain';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoutesStub, Outlet } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationClock } from '../components/location-clock';

/*
 * Settings > Taxes & currency is one page for two kinds of people: whoever manages the business, and whoever only types
 * the second currency's rate. What is not somebody's is not asked for, so it cannot be in what the browser gets.
 */
vi.setConfig({ testTimeout: 60_000 });

const api = vi.hoisted(() => ({
  viewer: { permissions: [] as string[], locationId: null as string | null },
  saved: 'l2',
  asked: [] as string[],
  sent: [] as { path: string; method: string; body: unknown }[],
}));

const LOCATIONS = [
  { id: 'l1', businessId: 'b1', businessName: 'Nonna’s Kitchen', name: 'Camden High St' },
  { id: 'l2', businessId: 'b2', businessName: 'Harbour Bar', name: 'Pier 7' },
].map((l) => ({ ...l, kind: 'venue', timezone: 'America/New_York' })) as Location[];
const business = (id: string, name: string) => ({
  id,
  name,
  legalName: `${name} LLC`,
  taxNumber: '12-3456789',
  currency: 'USD',
  countryCode: 'US',
  fiscalYearStartMonth: 1,
  defaultTaxCategoryId: `t-${id}`,
});
const rates = (businessId: string): SecondCurrency => ({
  businessId,
  enabled: true,
  rateMilli: 571_500,
  step: 100,
  rateSetAt: '2026-12-30T10:00:00.000Z',
  rateSetBy: 'Ana Costa',
  old: true,
  oldRelay: ['Pier 7'],
  history: [
    {
      at: '2026-12-30T10:00:00.000Z',
      byName: 'Ana Costa',
      what: ['rate'],
      rateMilli: 571_500,
      step: 100,
    },
  ],
});
const answer = (path: string): unknown => {
  const id = /^\/businesses\/(\w+)/.exec(path)?.[1] ?? '';
  if (path === '/me') return { membership: api.viewer };
  if (path === '/locations') return { locations: LOCATIONS };
  if (path === '/businesses')
    return { businesses: [business('b1', 'Nonna’s Kitchen'), business('b2', 'Harbour Bar')] };
  if (path.endsWith('/menu'))
    return {
      taxCategories: [{ id: `t-${id}`, name: 'Sales tax', ratePpm: 88_750, isActive: true }],
    };
  if (path.endsWith('/second-currency')) return rates(id);
  throw new Error(`asked for ${path}`);
};

vi.mock('../lib/api.server', () => ({
  api: (_: unknown, path: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method) api.sent.push({ path, method: init.method, body: init.body });
    else api.asked.push(path);
    return Promise.resolve({ ok: true, data: init?.method ? {} : answer(path) });
  },
  apiOrThrow: (_: unknown, path: string) => {
    api.asked.push(path);
    return Promise.resolve(answer(path));
  },
  getAuth: () => ({ accessToken: '' }),
}));
vi.mock('../lib/session.server', () => ({ readLocationId: () => Promise.resolve(api.saved) }));

const MANAGER = ['business:manage'];
const RATE = ['currency:rate'];
const load = async (permissions: string[], locationId: string | null = null) => {
  api.viewer = { permissions, locationId };
  const { loader } = await import('./settings');
  const request = new Request('http://hq/settings');
  return loader({ request, context: {} } as never);
};
async function read(loaderData: unknown) {
  const Page = (await import('./settings')).default as unknown as ComponentType<{
    loaderData: unknown;
  }>;
  const Stub = createRoutesStub([
    {
      id: 'routes/app-layout',
      path: '/',
      Component: () => (
        <LocationClock locations={LOCATIONS} currentLocationId="l2">
          <Outlet />
        </LocationClock>
      ),
      children: [{ index: true, Component: () => <Page loaderData={loaderData} /> }],
    },
  ]);
  return renderToStaticMarkup(
    <Stub
      hydrationData={{
        loaderData: { 'routes/app-layout': { me: { membership: api.viewer } } },
      }}
    />,
  );
}
const headings = (html: string) =>
  [...html.matchAll(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

beforeEach(() => {
  Object.assign(api, { saved: 'l2', asked: [], sent: [] });
});

describe('who gets which part of Taxes & currency', () => {
  it('both permissions: everything, and both parts of the business HQ is on', async () => {
    const data = await load([...MANAGER, ...RATE]);
    expect(data.taxes?.business.id).toBe('b2');
    expect(data.second?.businessId).toBe('b2');
    expect(data.taxes?.rates).toMatchObject([{ id: 't-b2' }]);
    const html = await read(data);
    expect(headings(html)).toEqual([
      'Taxes',
      'Tax rates',
      'Tax registration',
      'Price display',
      'Currency',
      'Second currency',
      'Rate',
      'On the bill',
      'How it looks',
      'Every rate',
      'Business',
    ]);
    expect(words(html)).toContain('Applies to Harbour Bar');
    // Each part saves on its own: no form stands in another one.
    for (const form of html.split('<form').slice(1))
      expect(form.indexOf('</form>')).toBeGreaterThan(-1);
    // What "Save changes" saves belongs to its form, wherever it stands on the page.
    for (const name of ['name', 'legalName', 'taxNumber', 'fiscalYearStartMonth'])
      expect(html, name).toMatch(
        new RegExp(
          `<(input|select)[^>]*name="${name}"[^>]*form="business-settings"|<(input|select)[^>]*form="business-settings"[^>]*name="${name}"`,
        ),
      );
  });

  it('the business alone: no second currency is asked for or shown', async () => {
    const data = await load(MANAGER);
    expect(data.second).toBeNull();
    expect(api.asked.filter((p) => p.includes('second-currency'))).toEqual([]);
    const html = await read(data);
    expect(headings(html)).not.toContain('Second currency');
    expect(words(html)).toContain('USD · US dollar');
  });

  it('the rate alone, also at one location only: nothing of the taxes or the business leaves the API', async () => {
    for (const locationId of [null, 'l2']) {
      api.asked = [];
      const data = await load(RATE, locationId);
      expect(data.taxes).toBeNull();
      expect(data.second?.businessId).toBe('b2');
      expect([...api.asked].sort()).toEqual([
        '/businesses/b2/second-currency',
        '/locations',
        '/me',
      ]);
      expect(JSON.stringify(data)).not.toMatch(/12-3456789|LLC|ratePpm/);
      const html = await read(data);
      expect(headings(html)).toEqual([
        'Currency',
        'Second currency',
        'Rate',
        'On the bill',
        'How it looks',
        'Every rate',
      ]);
      expect(html).not.toContain('Save changes');
      expect(html).not.toContain('business-settings');
      expect(words(html)).toContain('Applies to Harbour Bar');
    }
  });

  it('managing the business from one location opens nothing by itself', async () => {
    const data = await load([...MANAGER, ...RATE], 'l2');
    expect(data.taxes).toBeNull();
    expect(data.second).not.toBeNull();
    const opens = (permissions: string[], locationId: string | null) =>
      canOpenPage(hqPage('settings'), { permissions, locationId } as PageViewer);
    expect(opens(MANAGER, null)).toBe(true);
    expect(opens(MANAGER, 'l2')).toBe(false);
    expect(opens(RATE, null)).toBe(true);
    expect(opens(RATE, 'l2')).toBe(true);
    expect(opens(['menu:manage', 'location:manage'], null)).toBe(false);
  });
});

describe('saving', () => {
  const post = async (fields: Record<string, string>) => {
    const { action } = await import('./settings');
    const body = new URLSearchParams(fields);
    const request = new Request('http://hq/settings', { method: 'POST', body });
    return action({ request, context: {} } as never);
  };
  const id = '019b2a00-0000-7000-8000-000000000001';

  it('each part sends its own change and nothing of the others', async () => {
    const details = {
      name: 'Harbour Bar',
      legalName: '',
      taxNumber: '98-7',
      fiscalYearStartMonth: '4',
    };
    await post({ intent: 'business', businessId: id, ...details });
    await post({ intent: 'rate', businessId: id, rate: '571.5' });
    await post({ intent: 'second-currency', businessId: id, enabled: 'yes', step: '100' });
    expect(api.sent).toEqual([
      {
        path: `/businesses/${id}`,
        method: 'PATCH',
        body: {
          name: 'Harbour Bar',
          legalName: null,
          taxNumber: '98-7',
          fiscalYearStartMonth: 4,
          defaultTaxCategoryId: undefined,
        },
      },
      {
        path: `/businesses/${id}/second-currency/rate`,
        method: 'PUT',
        body: { rateMilli: 571_500, confirmJump: false },
      },
      {
        path: `/businesses/${id}/second-currency`,
        method: 'PUT',
        body: { enabled: true, step: 100 },
      },
    ]);
  });

  it('a form that names no part, or no business, saves nothing', async () => {
    expect(await post({ businessId: id, name: 'X' })).toMatchObject({ ok: false });
    expect(await post({ intent: 'business', businessId: '../x', name: 'X' })).toMatchObject({
      ok: false,
    });
    expect(api.sent).toEqual([]);
  });
});

it('the old address of the second currency leads to its part of the page', async () => {
  const { loader } = await import('./settings-second-currency');
  const res = (loader as unknown as () => Response)();
  expect(res.status).toBe(302);
  expect(res.headers.get('Location')).toBe('/settings#second-currency');
});
