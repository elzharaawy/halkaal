import { redactError, redactStatusLinks } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { redactStatusLinks as serverRedact } from '../../server/redact.mjs';

const TOKEN = 'Ab3_-xYz0123456789Ab3_-xYz0123456789Ab3_-xY';
const CODE = 'Ab3_-xYz0123456789Ab3_';

describe('status links never reach a log (phase 7 slice 9)', () => {
  const samples = [
    `GET /alpha-camden/orders/${TOKEN} 200 512 - 3.1 ms`,
    `GET /alpha-camden/orders/${TOKEN}?_data=routes%2Forder-status 200`,
    `GET /api/v1/public/online-orders/${TOKEN}`,
    `fetch failed: http://127.0.0.1:4000/api/v1/public/online-orders/${TOKEN} (ECONNREFUSED)`,
    'GET /api/v1/orders/0190a2b4-7c1d-7e2f-8a3b-4c5d6e7f8a9b/payments 201',
    'GET /alpha-camden 200',
    `GET /alpha-camden/t/${CODE} 200 512 - 3.1 ms`,
    `POST /alpha-camden/t/${CODE}?index 200`,
    `Table page failed for http://localhost:5174/alpha-camden/t/${CODE}.data`,
    'GET /alpha-camden/t/short 404',
    // An address inside another one, as the router asks for it.
    `GET /__manifest?paths=%2Falpha-camden%2Ft%2F${CODE}&version=1 200`,
    `GET /__manifest?paths=%2Falpha-camden%2Forders%2F${TOKEN}&version=1 200`,
  ];

  it('replaces the 43-character token, leaves ids and other addresses alone', () => {
    expect(TOKEN).toHaveLength(43);
    const out = samples.map(redactStatusLinks);
    for (const line of out) expect(line).not.toContain(TOKEN);
    expect(out[0]).toBe('GET /alpha-camden/orders/[redacted] 200 512 - 3.1 ms');
    expect(out[2]).toBe('GET /api/v1/public/online-orders/[redacted]');
    expect(out[4]).toBe(samples[4]);
    expect(out[5]).toBe(samples[5]);
    // A table's code is a secret too (docs/phase-8-plan.md §10).
    for (const line of out) expect(line).not.toContain(CODE);
    expect(out[6]).toBe('GET /alpha-camden/t/[redacted] 200 512 - 3.1 ms');
    expect(out[8]).toBe(
      'Table page failed for http://localhost:5174/alpha-camden/t/[redacted].data',
    );
    expect(out[9]).toBe(samples[9]);
  });

  it("the storefront server's copy redacts exactly the same", () => {
    expect(samples.map(serverRedact)).toEqual(samples.map(redactStatusLinks));
  });

  it('redacts error messages and stacks', () => {
    const err = new Error(`Status page failed for /alpha-camden/orders/${TOKEN}`);
    const safe = redactError(err) as Error;
    expect(safe.message).toBe('Status page failed for /alpha-camden/orders/[redacted]');
    expect(safe.stack).not.toContain(TOKEN);
    expect(redactError(`/orders/${TOKEN}`)).toBe('/orders/[redacted]');
  });
});
