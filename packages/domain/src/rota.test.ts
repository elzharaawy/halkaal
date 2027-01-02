import { describe, expect, it } from 'vitest';
import { ppmPercent, rotaHours, rotaShiftInputSchema } from './rota';

const shift = {
  membershipId: '019b2a00-0000-7000-8000-000000000032',
  jobRoleId: null,
  startsAt: '2026-12-21T16:00:00.000Z',
  endsAt: '2026-12-22T00:00:00.000Z',
  breakMinutes: 30,
};

describe('rota schemas (slice 5)', () => {
  it('takes a shift up to 16 hours with a break shorter than it', () => {
    expect(rotaShiftInputSchema.safeParse(shift).success).toBe(true);
    const bad = (over: object) => rotaShiftInputSchema.safeParse({ ...shift, ...over }).success;
    expect(bad({ endsAt: shift.startsAt })).toBe(false);
    expect(bad({ endsAt: '2026-12-22T08:30:00.000Z' })).toBe(false);
    expect(bad({ breakMinutes: 480 })).toBe(false);
    // An open shift needs a job role.
    expect(bad({ membershipId: null })).toBe(false);
    expect(bad({ membershipId: null, jobRoleId: '019b2a00-0000-7000-8000-000000000099' })).toBe(
      true,
    );
  });

  it('shows hours with one decimal and labour % from parts per million', () => {
    expect(rotaHours(40.5 * 3600)).toBe('40.5');
    expect(rotaHours(412.5 * 3600)).toBe('412.5');
    expect(ppmPercent(287_719)).toBe('28.8%');
    expect(ppmPercent(300_000)).toBe('30.0%');
  });
});
