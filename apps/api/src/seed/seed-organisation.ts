import { schema } from '@tably/db/pg';
import {
  PERMISSIONS,
  TRIAL_DAYS,
  TRIAL_PLAN,
  type Permission,
  type SystemRole,
} from '@tably/domain';
import { SYSTEM_ACCOUNT_CODES, US_HOSPITALITY_CHART } from '@tably/ledger';
import { hashSecret, sha256 } from '../auth/crypto';
import type { Db } from '../db';

const ROLE_PERMISSIONS: Record<SystemRole, readonly Permission[]> = {
  owner: PERMISSIONS,
  manager: [
    'location:manage',
    'staff:manage',
    'devices:manage',
    'menu:manage',
    'ledger:read',
    'orders:void',
    'orders:discount',
    'orders:change_others',
    'customers:manage',
    'invoices:view',
    'invoices:manage',
    'quotations:manage',
    'currency:rate',
    'payments:take',
    'payments:refund',
    'payments:confirm',
    'shifts:manage',
    'shifts:cashier',
    'reports:read',
    'pos:use',
    'tables:answer',
    'reports:table_orders',
    'reports:customer_ledger',
    'reports:supplier_aging',
    'reports:kitchen_reprints',
    'kds:use',
    'inventory:view',
    'inventory:manage',
    'inventory:receive',
    'inventory:count',
    'inventory:categories',
    'inventory:places',
    'inventory:dashboard',
    'inventory:closing',
    'time:approve',
    'staff:schedule',
    'storefront:manage',
  ],
  staff: ['pos:use', 'tables:answer', 'kds:use', 'payments:take'],
  // Phase 5 decision 7: the books of the whole business, and the reports. finance:approve decides
  // the manual entries still waiting from the old $500 rule.
  bookkeeper: [
    'finance:view',
    'finance:manage',
    'finance:approve',
    'finance:edit_posted',
    'finance:close',
    'finance:cash_flow',
    'finance:transfer',
    'assets:view',
    'assets:manage',
    'reports:read',
    'reports:customer_ledger',
    'reports:supplier_aging',
    'reports:write_offs',
    'reports:staff_credit',
    'reports:credit_transfers',
    'invoices:view',
  ],
  // Phase 6 slice 7: runs payroll (pay rates, pay runs, leave policies), approves time and plans the rota. Only someone
  // who runs payroll may make or change one.
  payroll_admin: ['payroll:run', 'time:approve', 'staff:schedule', 'reports:read'],
};

const ROLE_NAMES: Record<SystemRole, string> = {
  owner: 'Owner',
  manager: 'Manager',
  staff: 'Staff',
  bookkeeper: 'Bookkeeper',
  payroll_admin: 'Payroll admin',
};

export interface OrganisationSeed {
  ids: {
    org: string;
    business: string;
    location: string;
    roles: Record<SystemRole, string>;
    ownerUser: string;
    ownerMembership: string;
    staffUser: string;
    staffMembership: string;
    device: string;
  };
  orgName: string;
  orgSlug: string;
  businessName: string;
  locationName: string;
  ownerEmail: string;
  ownerName: string;
  ownerPassword: string;
  staffName: string;
  staffPin: string;
  deviceName: string;
  deviceToken: string;
  /** Optionally, a manager at the location who approves voids and refunds with a PIN. */
  manager?: { userId: string; membershipId: string; name: string; pin: string };
  /** Optionally, a kitchen display already paired to the location. */
  kitchenDisplay?: { id: string; name: string; token: string };
}

/**
 * Create (or leave in place) one organisation > business > location with roles, an owner,
 * a PIN-only staff member, a registered terminal and the US starter chart of accounts.
 * Must run as the schema owner (bypasses RLS). Idempotent: existing rows are left untouched.
 */
export async function seedOrganisation(db: Db, s: OrganisationSeed): Promise<void> {
  const { ids } = s;
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.organisations)
      .values({ id: ids.org, name: s.orgName, slug: s.orgSlug })
      .onConflictDoNothing();
    await tx
      .insert(schema.businesses)
      .values({
        id: ids.business,
        orgId: ids.org,
        name: s.businessName,
        countryCode: 'US',
        currency: 'USD',
      })
      .onConflictDoNothing();
    await tx
      .insert(schema.locations)
      .values({ id: ids.location, orgId: ids.org, businessId: ids.business, name: s.locationName })
      .onConflictDoNothing();
    // Every organisation starts on a trial of Pro (phase 7 §14.5); an existing subscription is left alone.
    await tx
      .insert(schema.subscriptions)
      .values({
        orgId: ids.org,
        planKey: TRIAL_PLAN,
        status: 'trialing',
        trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000),
      })
      .onConflictDoNothing();

    for (const key of Object.keys(ROLE_PERMISSIONS) as SystemRole[]) {
      await tx
        .insert(schema.roles)
        .values({
          id: ids.roles[key],
          orgId: ids.org,
          key,
          name: ROLE_NAMES[key],
          permissions: [...ROLE_PERMISSIONS[key]],
          isSystem: true,
        })
        .onConflictDoUpdate({
          target: [schema.roles.orgId, schema.roles.key],
          set: { permissions: [...ROLE_PERMISSIONS[key]] },
        });
    }

    await tx
      .insert(schema.users)
      .values([
        {
          id: ids.ownerUser,
          email: s.ownerEmail,
          displayName: s.ownerName,
          passwordHash: await hashSecret(s.ownerPassword),
        },
        { id: ids.staffUser, email: null, displayName: s.staffName },
      ])
      .onConflictDoNothing();

    await tx
      .insert(schema.memberships)
      .values([
        { id: ids.ownerMembership, orgId: ids.org, userId: ids.ownerUser, roleId: ids.roles.owner },
        {
          id: ids.staffMembership,
          orgId: ids.org,
          userId: ids.staffUser,
          roleId: ids.roles.staff,
          businessId: ids.business,
          locationId: ids.location,
          pinHash: await hashSecret(s.staffPin),
        },
      ])
      .onConflictDoNothing();

    if (s.manager) {
      await tx
        .insert(schema.users)
        .values({ id: s.manager.userId, email: null, displayName: s.manager.name })
        .onConflictDoNothing();
      await tx
        .insert(schema.memberships)
        .values({
          id: s.manager.membershipId,
          orgId: ids.org,
          userId: s.manager.userId,
          roleId: ids.roles.manager,
          businessId: ids.business,
          locationId: ids.location,
          pinHash: await hashSecret(s.manager.pin),
        })
        .onConflictDoNothing();
    }

    await tx
      .insert(schema.devices)
      .values({
        id: ids.device,
        orgId: ids.org,
        businessId: ids.business,
        locationId: ids.location,
        name: s.deviceName,
        kind: 'terminal',
        tokenHash: sha256(s.deviceToken),
      })
      .onConflictDoNothing();

    if (s.kitchenDisplay)
      await tx
        .insert(schema.devices)
        .values({
          id: s.kitchenDisplay.id,
          orgId: ids.org,
          businessId: ids.business,
          locationId: ids.location,
          name: s.kitchenDisplay.name,
          kind: 'kds',
          tokenHash: sha256(s.kitchenDisplay.token),
        })
        .onConflictDoNothing();

    await tx
      .insert(schema.accounts)
      .values(
        US_HOSPITALITY_CHART.map((a) => ({
          orgId: ids.org,
          businessId: ids.business,
          code: a.code,
          name: a.name,
          type: a.type,
          currency: 'USD',
          isSystem: SYSTEM_ACCOUNT_CODES.includes(a.code),
          purpose: a.purpose ?? null,
          cashFlow: a.cashFlow ?? null,
        })),
      )
      .onConflictDoNothing();
  });
}

/** The demo tenant used by `pnpm db:seed`. Fixed ids so re-running the seed is harmless. */
export const DEMO_SEED_IDS: OrganisationSeed['ids'] = {
  org: '019b2a00-0000-7000-8000-000000000001',
  business: '019b2a00-0000-7000-8000-000000000002',
  location: '019b2a00-0000-7000-8000-000000000003',
  roles: {
    owner: '019b2a00-0000-7000-8000-000000000011',
    manager: '019b2a00-0000-7000-8000-000000000012',
    staff: '019b2a00-0000-7000-8000-000000000013',
    bookkeeper: '019b2a00-0000-7000-8000-000000000014',
    payroll_admin: '019b2a00-0000-7000-8000-000000000015',
  },
  ownerUser: '019b2a00-0000-7000-8000-000000000021',
  ownerMembership: '019b2a00-0000-7000-8000-000000000031',
  staffUser: '019b2a00-0000-7000-8000-000000000022',
  staffMembership: '019b2a00-0000-7000-8000-000000000032',
  device: '019b2a00-0000-7000-8000-000000000041',
};

/** The demo manager (approves voids and refunds on the terminal). */
export const DEMO_MANAGER = {
  userId: '019b2a00-0000-7000-8000-000000000023',
  membershipId: '019b2a00-0000-7000-8000-000000000033',
  name: 'Ana Costa',
};

/** The demo kitchen display (its id is outside `ids` so test organisations need not have one). */
export const DEMO_KDS_ID = '019b2a00-0000-7000-8000-000000000042';
