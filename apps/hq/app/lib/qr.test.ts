import { describe, expect, it } from 'vitest';
import { codeCards } from './qr';

const place = { slug: 'nonnas', locationName: 'Camden', pickupOrders: false };
const tables = [{ id: '019b2a00-0001-7000-8000-000000000001', name: '12', area: 'Main' }];

describe('QR codes', () => {
  it('has one for the location and one per table, each opening the online menu', () => {
    const cards = codeCards('https://eat.example', place, tables, { on: false, codes: [] });
    expect(cards.map((c) => [c.title, c.url])).toEqual([
      ['Camden', 'https://eat.example/nonnas'],
      ['Table 12', 'https://eat.example/nonnas?table=019b2a00-0001-7000-8000-000000000001'],
    ]);
    expect(cards.map((c) => c.hint)).toEqual(['Scan for our menu', 'Scan to see our menu']);
  });

  it("holds a table's secret code, never its id, while the venue takes table orders", () => {
    const code = 'A'.repeat(22);
    const [location, table] = codeCards(
      'https://eat.example',
      { ...place, pickupOrders: true },
      tables,
      {
        on: true,
        codes: [{ tableId: tables[0]!.id, code, madeAt: '', madeByName: 'Alex', renewed: false }],
      },
    );
    expect(location!.hint).toBe('Scan for our menu and pickup orders');
    expect(table).toMatchObject({
      url: `https://eat.example/nonnas/t/${code}`,
      hint: 'Scan to order',
    });
  });
});
