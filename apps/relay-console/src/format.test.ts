import { describe, expect, it } from 'vitest';
import { age, countdown, every, offset, relayShortId, relayUrl, size, uptime } from './format';

describe('console formatting', () => {
  it('formats ids, uptime, countdowns and the LAN address', () => {
    expect(relayShortId('01900000-0000-7000-8000-0000000019c0')).toBe('RLY-19C0');
    expect(uptime(6 * 86_400 + 100)).toBe('up 6 days');
    expect(uptime(3 * 3_600)).toBe('up 3 h');
    expect(uptime(5)).toBe('up 1 min');
    const now = Date.parse('2026-12-19T12:00:00Z');
    expect(countdown('2026-12-19T12:08:42Z', now)).toBe('8:42');
    expect(countdown('2026-12-19T11:00:00Z', now)).toBe('0:00');
    expect(relayUrl(['192.168.1.20'], 4100)).toBe('http://192.168.1.20:4100');
    expect(relayUrl([], 4100)).toBe('http://localhost:4100');
  });

  it('formats queue sizes, ages and the retry interval like the design', () => {
    expect(size(820)).toBe('0.8 KB');
    expect(size(1229)).toBe('1.2 KB');
    expect(size(14_438)).toBe('14.1 KB');
    expect(size(186_368)).toBe('182 KB');
    expect(size(10)).toBe('0.1 KB');
    expect(size(3 * 1024 * 1024)).toBe('3.0 MB');
    const now = Date.parse('2026-12-19T14:11:00Z');
    expect(age('2026-12-19T12:07:00Z', now)).toBe('2h 04m');
    expect(age('2026-12-19T14:10:15Z', now)).toBe('45s');
    expect(age('2026-12-19T13:59:00Z', now)).toBe('12m');
    expect(age('2026-12-15T14:11:00Z', now)).toBe('4 days');
    expect(every(30_000)).toBe('every 30s');
    expect(offset(-185_000)).toBe('3 min 05 s');
    expect(offset(4_320_000)).toBe('1 h 12 min');
    expect(offset(900)).toBe('1 s');
    expect(every(240_000)).toBe('every 4 min');
  });
});
