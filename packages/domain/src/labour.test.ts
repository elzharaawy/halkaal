import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  hoursLabel,
  labourSettingsInputSchema,
  localDateTime,
  payPeriodInputSchema,
  timeChangeInputSchema,
  wallTimeInstant,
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

describe('timesheet helpers (slice 4)', () => {
  it('shows an instant as the wall time of the location, and reads it back', () => {
    expect(localDateTime('2026-12-18T21:02:00Z', 'America/New_York')).toBe('2026-12-18T16:02');
    expect(wallTimeInstant('2026-12-18T16:02', 'America/New_York')).toBe(
      '2026-12-18T21:02:00.000Z',
    );
    // Summer time: four hours behind UTC.
    expect(wallTimeInstant('2026-07-04T23:10', 'America/New_York')).toBe(
      '2026-07-05T03:10:00.000Z',
    );
    expect(() => wallTimeInstant('16:02', 'America/New_York')).toThrow();
  });

  it('round-trips any minute of a year in a US time zone (but the hour that happens twice in November)', () => {
    // 1:00-2:00 on Nov 1 2026 comes twice in Chicago (06:00-08:00 UTC): its wall time names two instants.
    const twiceFrom = Date.UTC(2026, 10, 1, 6);
    const twiceTo = Date.UTC(2026, 10, 1, 8);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 365 * 24 * 60 }), (minute) => {
        const at = Date.UTC(2026, 0, 1) + minute * 60_000;
        fc.pre(at < twiceFrom || at >= twiceTo);
        const iso = new Date(at).toISOString();
        const local = localDateTime(iso, 'America/Chicago');
        expect(wallTimeInstant(local, 'America/Chicago')).toBe(iso);
      }),
    );
  });

  it('shows hours with two decimals', () => {
    expect(hoursLabel(9_000)).toBe('2.50');
    expect(hoursLabel(0)).toBe('0.00');
  });

  it('needs a reason for an edit and keeps pay periods short and in order', () => {
    const base = { kind: 'close', clockedOutAt: '2026-12-18T23:10:00.000Z' };
    expect(timeChangeInputSchema.safeParse({ ...base, reason: '' }).success).toBe(false);
    expect(timeChangeInputSchema.safeParse({ ...base, reason: 'Forgot' }).success).toBe(true);
    const period = { startsOn: '2026-12-15', endsOn: '2026-12-21', payDate: '2026-12-26' };
    expect(payPeriodInputSchema.safeParse(period).success).toBe(true);
    expect(payPeriodInputSchema.safeParse({ ...period, endsOn: '2026-12-14' }).success).toBe(false);
    expect(payPeriodInputSchema.safeParse({ ...period, endsOn: '2027-01-31' }).success).toBe(false);
  });
});
