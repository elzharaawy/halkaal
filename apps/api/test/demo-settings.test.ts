import { describe, expect, it } from 'vitest';
import { demoSettings } from '../src/seed/demo-settings';

const staging = {
  TABLY_STAGING: 'true',
  NODE_ENV: 'production',
  SEED_OWNER_PASSWORD: 'a-long-enough-one',
  SEED_DEVICE_TOKEN: 'a'.repeat(40),
  SEED_KDS_TOKEN: 'b'.repeat(40),
  SEED_STAFF_PIN: '7391',
  SEED_MANAGER_PIN: '8264',
};

describe('the demo seed on a test copy', () => {
  it('keeps the known logins for development and refuses production', () => {
    expect(demoSettings({})).toMatchObject({ staffPin: '1234', businessName: "Nonna's Kitchen" });
    expect(() => demoSettings({ NODE_ENV: 'production' })).toThrow('Refusing');
  });

  it('takes its own logins and marks the business as a test', () => {
    expect(demoSettings(staging)).toMatchObject({
      staging: true,
      businessName: "Nonna's Kitchen (TEST)",
      staffPin: '7391',
      managerPin: '8264',
    });
  });

  it.each([
    ['SEED_OWNER_PASSWORD', 'tably-dev-password', 'written in git'],
    ['SEED_DEVICE_TOKEN', 'dev-terminal-token', 'written in git'],
    ['SEED_KDS_TOKEN', '', 'not set'],
    ['SEED_STAFF_PIN', '4321', 'written in git'],
    ['SEED_MANAGER_PIN', '1234', 'written in git'],
    ['SEED_MANAGER_PIN', '7391', 'must differ'],
    ['SEED_STAFF_PIN', 'abcd', 'digits'],
    ['SEED_OWNER_PASSWORD', 'short', 'at least 12'],
  ])('refuses %s = "%s"', (key, value, why) => {
    expect(() => demoSettings({ ...staging, [key]: value })).toThrow(why);
  });

  it('never repeats a refused value', () => {
    expect(() => demoSettings({ ...staging, SEED_OWNER_PASSWORD: 'my-secret' })).not.toThrow(
      'my-secret',
    );
  });
});
