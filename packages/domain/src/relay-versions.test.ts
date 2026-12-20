import { describe, expect, it } from 'vitest';
import { compareVersions, relayVersionSchema } from './relay-schemas';

describe('Relay versions', () => {
  it('orders versions by semver precedence', () => {
    const sorted = [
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
