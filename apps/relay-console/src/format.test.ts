import { describe, expect, it } from 'vitest';
import { countdown, relayShortId, relayUrl, uptime } from './format';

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
});
