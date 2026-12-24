import { describe, expect, it } from 'vitest';
import { codeCards } from './qr';

describe('QR codes', () => {
  it('has one for the location and one per table, each opening the online menu', () => {
    const cards = codeCards('https://eat.example', { slug: 'nonnas', locationName: 'Camden' }, [
      { id: '019b2a00-0001-7000-8000-000000000001', name: '12', area: 'Main' },
    ]);
    expect(cards.map((c) => [c.title, c.url])).toEqual([
      ['Camden', 'https://eat.example/nonnas'],
      ['Table 12', 'https://eat.example/nonnas?table=019b2a00-0001-7000-8000-000000000001'],
    ]);
  });
});
