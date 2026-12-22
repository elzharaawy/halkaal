import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  labourSettingsInputSchema,
  minimumOn,
  overtimeWarning,
  payRuleWarning,
  rateSpans,
  ratesOn,
  staffProfileInputSchema,
  type RateVersion,
} from './labour';

const v = (over: Partial<RateVersion>): RateVersion => ({
  id: 'x',
  jobRoleId: 'server',
  rateMinor: 1_250,
  validFrom: '2026-01-01',
  active: true,
  createdAt: '2026-01-01T10:00:00Z',
  ...over,
});

describe('pay rates over time', () => {
  const versions = [
    v({ id: 'a', rateMinor: 1_100, validFrom: '2025-03-03' }),
    v({ id: 'b', rateMinor: 1_250, validFrom: '2026-01-01' }),
    v({ id: 'c', jobRoleId: 'bar', rateMinor: 1_400, validFrom: '2026-01-01' }),
    v({ id: 'd', jobRoleId: 'bar', validFrom: '2026-06-01', active: false }),
  ];

  it('takes the latest change on or before the day, and drops a role taken away', () => {
    expect(ratesOn(versions, '2025-12-31').map((r) => r.id)).toEqual(['a']);
    expect(ratesOn(versions, '2026-01-01').map((r) => r.id)).toEqual(['b', 'c']);
    expect(ratesOn(versions, '2026-06-01').map((r) => r.id)).toEqual(['b']);
    expect(ratesOn(versions, '2025-01-01')).toEqual([]);
  });

  it('a second change on the same day replaces the first', () => {
    const fixed = [
      ...versions,
      v({ id: 'e', rateMinor: 1_300, createdAt: '2026-01-02T09:00:00Z' }),
    ];
    expect(ratesOn(fixed, '2026-03-01').find((r) => r.jobRoleId === 'server')!.id).toBe('e');
  });

  it('each change ends the day before the next of the same role', () => {
    expect(rateSpans(versions).map((r) => [r.id, r.validTo])).toEqual([
      ['a', '2025-12-31'],
      ['b', null],
      ['c', '2026-05-31'],
      ['d', null],
    ]);
  });

  it('whatever the order of changes, a day has at most one rate per role', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            jobRoleId: fc.constantFrom('server', 'bar', 'cook'),
            offset: fc.integer({ min: 0, max: 60 }),
            active: fc.boolean(),
            created: fc.integer({ min: 0, max: 1_000 }),
          }),
          { maxLength: 30 },
        ),
        fc.integer({ min: 0, max: 70 }),
        (changes, at) => {
          const iso = (n: number) =>
            new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
          const vs = changes.map((c, i) =>
            v({
              id: String(i),
              jobRoleId: c.jobRoleId,
              validFrom: iso(c.offset),
              active: c.active,
              createdAt: new Date(c.created * 1_000).toISOString(),
            }),
          );
          const on = ratesOn(vs, iso(at));
          expect(new Set(on.map((r) => r.jobRoleId)).size).toBe(on.length);
          for (const r of on) expect(r.validFrom <= iso(at)).toBe(true);
        },
      ),
    );
  });
});

describe('labour settings', () => {
  it('warns for states whose overtime rules are not built, and for no state', () => {
    expect(overtimeWarning('NY')).toBeNull();
    expect(overtimeWarning('TX')).toBeNull();
    expect(overtimeWarning('CA')).toContain('California has its own overtime rules');
    expect(overtimeWarning('AK')).toContain('Alaska');
    expect(overtimeWarning(null)).toContain('Set the state');
    expect(payRuleWarning('NY')).toContain(
      'New York has a pay rule Tably does not calculate (spread of hours',
    );
    expect(payRuleWarning('CA')).toBeNull();
    expect(payRuleWarning(null)).toBeNull();
  });

  it('takes the minimum in force on a day', () => {
    const w = [{ validFrom: '2026-01-01' }, { validFrom: '2027-01-01' }];
    expect(minimumOn(w, '2026-12-31')).toBe(w[0]);
    expect(minimumOn(w, '2027-01-01')).toBe(w[1]);
    expect(minimumOn(w, '2025-06-01')).toBeNull();
  });

  it('refuses half an automatic break, a salary on an hourly profile, and a payroll id that looks like an SSN with spaces', () => {
    const base = {
      state: 'NY',
      workweekStart: 1,
      overtimeRule: 'weekly40',
      roundingMinutes: 0,
      autoBreakMinutes: null,
      autoBreakAfterMinutes: null,
    };
    expect(labourSettingsInputSchema.safeParse(base).success).toBe(true);
    expect(labourSettingsInputSchema.safeParse({ ...base, autoBreakMinutes: 30 }).success).toBe(
      false,
    );
    expect(
      labourSettingsInputSchema.safeParse({ ...base, overtimeRule: 'california' }).success,
    ).toBe(false);
    const profile = {
      employmentType: 'hourly',
      homeLocationId: null,
      startedOn: '2026-01-01',
    };
    expect(staffProfileInputSchema.safeParse(profile).success).toBe(true);
    expect(staffProfileInputSchema.safeParse({ ...profile, salaryMinor: 5_000_000 }).success).toBe(
      false,
    );
    expect(
      staffProfileInputSchema.safeParse({ ...profile, payrollId: '123 45 6789' }).success,
    ).toBe(false);
    expect(staffProfileInputSchema.safeParse({ ...profile, endedOn: '2025-12-31' }).success).toBe(
      false,
    );
  });
});
