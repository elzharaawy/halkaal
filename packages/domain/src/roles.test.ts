import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from './enums';
import {
  beyondAccess,
  OWNER_ONLY_PERMISSIONS,
  PERMISSION_GROUPS,
  UNUSED_PERMISSIONS,
  withNeeded,
} from './roles';

describe('roles', () => {
  it('shows every permission once, or says why it is left out', () => {
    const shown = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.key));
    expect([...shown, ...OWNER_ONLY_PERMISSIONS, ...UNUSED_PERMISSIONS].sort()).toEqual(
      [...PERMISSIONS].sort(),
    );
  });

  it('adds what a permission is of no use without', () => {
    expect(withNeeded(['finance:close', 'payments:take'])).toEqual([
      'payments:take',
      'pos:use',
      'finance:view',
      'finance:close',
    ]);
  });

  it('says what a role may do that its giver may not', () => {
    expect(beyondAccess(['pos:use', 'kds:use', 'payroll:run'], ['pos:use'])).toEqual([
      'payroll:run',
    ]);
    expect(beyondAccess(['pos:use'], ['pos:use', 'orders:void'])).toEqual([]);
  });
});
