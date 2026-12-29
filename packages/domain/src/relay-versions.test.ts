import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  relayUpdateState,
  relayVersionSchema,
  rolloutOffer,
  type RelaySoftware,
} from './relay-schemas';

describe('Relay versions', () => {
  it('orders versions by semver precedence', () => {
    const sorted = [
      // The reprints release is newer than the table orders one it replaces.
      '0.1.9',
      '0.1.10',
      '0.1.11',
      '0.9.0',
      '0.10.0',
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1',
      '1.2.0',
      '10.0.0',
    ];
    for (let i = 0; i < sorted.length; i++)
      for (let j = 0; j < sorted.length; j++)
        expect(
          Math.sign(compareVersions(sorted[i]!, sorted[j]!)),
          `${sorted[i]} vs ${sorted[j]}`,
        ).toBe(Math.sign(i - j));
  });

  it('accepts only plain versions', () => {
    for (const ok of ['0.1.0', '12.3.45', '1.5.0-beta.2'])
      expect(relayVersionSchema.safeParse(ok).success).toBe(true);
    for (const bad of ['1.0', 'v1.0.0', '1.0.0/../../x', '1.0.0-', '1.0.0+build'])
      expect(relayVersionSchema.safeParse(bad).success, bad).toBe(false);
  });
});

describe('update rollout', () => {
  const releases = [{ version: '1.3.0' }, { version: '1.2.0' }, { version: '1.1.0' }];
  const open = { paused: false, everyoneVersion: '1.2.0' };

  it('gives pilots the newest release and everyone else up to what was released to everyone', () => {
    expect(rolloutOffer(releases, '1.0.0', open, true)).toBe('1.3.0');
    expect(rolloutOffer(releases, '1.0.0', open, false)).toBe('1.2.0');
    expect(rolloutOffer(releases, '1.2.0', open, false)).toBeNull();
    expect(rolloutOffer(releases, '1.3.0', open, true)).toBeNull();
    expect(
      rolloutOffer(releases, '1.0.0', { paused: false, everyoneVersion: null }, false),
    ).toBeNull();
    expect(rolloutOffer(releases, '1.0.0', { ...open, paused: true }, true)).toBeNull();
  });

  it('sums a Relay up in one state for HQ', () => {
    const sw: RelaySoftware = {
      version: '1.1.0',
      autoUpdates: true,
      staged: null,
      waitingFor: [],
      lastCheckAt: null,
      error: null,
      failed: [],
    };
    expect(relayUpdateState(null, null, false)).toBe('unknown');
    expect(relayUpdateState({ ...sw, autoUpdates: false }, '1.2.0', false)).toBe('off');
    expect(relayUpdateState({ ...sw, staged: '1.2.0', waitingFor: ['drawer'] }, null, false)).toBe(
      'waiting',
    );
    expect(relayUpdateState({ ...sw, error: 'boom' }, null, false)).toBe('error');
    expect(relayUpdateState({ ...sw, failed: ['1.2.0'] }, null, false)).toBe('rolled_back');
    // An old failure, since updated past it, no longer counts.
    expect(relayUpdateState({ ...sw, version: '1.3.0', failed: ['1.2.0'] }, null, false)).toBe(
      'up_to_date',
    );
    expect(relayUpdateState(sw, '1.2.0', false)).toBe('available');
    expect(relayUpdateState(sw, null, true)).toBe('paused');
    expect(relayUpdateState(sw, null, false)).toBe('up_to_date');
  });
});
