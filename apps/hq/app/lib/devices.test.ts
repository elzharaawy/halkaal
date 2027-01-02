import type { Device } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { revokeQuestion, stillWorks } from './devices';

const device = (stops: Device['stops'], over: Partial<Device> = {}): Device => ({
  id: '01900000-0000-7000-8000-000000000001',
  name: 'Bar tablet',
  kind: 'terminal',
  locationId: '01900000-0000-7000-8000-000000000002',
  locationName: 'Camden High St',
  lastSeenAt: null,
  revokedAt: '2027-01-02T12:00:00.000Z',
  createdAt: '2026-12-01T12:00:00.000Z',
  behindRelay: false,
  stops,
  ...over,
});

describe('what HQ says about revoking a device', () => {
  it('a revoked device that may still work says until when', () => {
    expect(stillWorks(device('offline'))).toBe('Keeps working until the Relay is back online');
    expect(stillWorks(device('soon'))).toBe('Stops within a minute');
    expect(stillWorks(device('update'))).toBe('May keep working: the Relay needs an update');
    expect(stillWorks(device('now'))).toBeNull();
    // One that is in use has nothing to say about that.
    expect(stillWorks(device('offline', { revokedAt: null }))).toBeNull();
  });

  it('asks before, and says the same', () => {
    const ask = (stops: Device['stops']) => revokeQuestion(device(stops, { revokedAt: null }));
    expect(ask('now')).toBe('Revoke Bar tablet? It will be signed out immediately.');
    expect(ask('soon')).toBe(
      'Revoke Bar tablet? It will be signed out within a minute. Orders it has saved stay on the Relay.',
    );
    expect(ask('offline')).toBe(
      'Revoke Bar tablet? The Relay at Camden High St is offline: this device keeps working until the Relay is back online. Orders it has saved stay on the Relay.',
    );
    expect(ask('update')).toBe(
      'Revoke Bar tablet? The Relay at Camden High St needs an update for this: until then a device that was paired on the Relay keeps working. Orders it has saved stay on the Relay.',
    );
  });
});
