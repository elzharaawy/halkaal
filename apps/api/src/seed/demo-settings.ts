/*
 * What the demo seed is told. On a developer's machine everything has a default that is written in git. A private test
 * copy online (`TABLY_STAGING=true`, docs/staging-steps.md) has none of them: the repository is public, so a copy with a
 * known password or PIN would be open to anybody who gets past its front door.
 */

export interface DemoSettings {
  staging: boolean;
  businessName: string;
  ownerPassword: string;
  deviceToken: string;
  kdsToken: string;
  staffPin: string;
  managerPin: string;
}

const DEV = {
  SEED_OWNER_PASSWORD: 'tably-dev-password',
  SEED_DEVICE_TOKEN: 'dev-terminal-token',
  SEED_KDS_TOKEN: 'dev-kds-token',
  SEED_STAFF_PIN: '1234',
  SEED_MANAGER_PIN: '4321',
} as const;
type Key = keyof typeof DEV;

const MIN_LENGTH: Record<Key, number> = {
  SEED_OWNER_PASSWORD: 12,
  SEED_DEVICE_TOKEN: 32,
  SEED_KDS_TOKEN: 32,
  SEED_STAFF_PIN: 4,
  SEED_MANAGER_PIN: 4,
};

export function demoSettings(env: NodeJS.ProcessEnv): DemoSettings {
  const staging = env.TABLY_STAGING === 'true';
  if (env.NODE_ENV === 'production' && !staging)
    throw new Error('Refusing to seed demo data in production');
  const problems: string[] = [];
  const read = (key: Key): string => {
    const value = env[key];
    if (!staging) return value || DEV[key];
    // Never the value itself: this ends up in a log.
    if (!value) problems.push(`${key} is not set`);
    else if ((Object.values(DEV) as string[]).includes(value))
      problems.push(`${key} is the value written in git`);
    else if (value.length < MIN_LENGTH[key])
      problems.push(`${key} needs at least ${MIN_LENGTH[key]} characters`);
    else if (key.endsWith('_PIN') && !/^\d{4,6}$/.test(value))
      problems.push(`${key} must be 4 to 6 digits`);
    return value ?? '';
  };
  const settings: DemoSettings = {
    staging,
    businessName:
      env.SEED_BUSINESS_NAME || (staging ? "Nonna's Kitchen (TEST)" : "Nonna's Kitchen"),
    ownerPassword: read('SEED_OWNER_PASSWORD'),
    deviceToken: read('SEED_DEVICE_TOKEN'),
    kdsToken: read('SEED_KDS_TOKEN'),
    staffPin: read('SEED_STAFF_PIN'),
    managerPin: read('SEED_MANAGER_PIN'),
  };
  if (staging && settings.staffPin && settings.staffPin === settings.managerPin)
    problems.push('SEED_STAFF_PIN and SEED_MANAGER_PIN must differ');
  if (problems.length > 0)
    throw new Error(
      `The demo seed's settings are not safe for a test copy:\n  ${problems.join('\n  ')}`,
    );
  return settings;
}
