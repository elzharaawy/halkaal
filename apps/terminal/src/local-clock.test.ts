import { type ClockState } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { applyClock, clockAt, ClockRefused, type LocalClock } from './local-clock';

const ROLE = '0190a000-0000-7000-8000-000000000001';
const ENTRY = '0190a000-0000-7000-8000-000000000002';
const t = (hhmm: string) => `2026-12-22T${hhmm}:00.000Z`;

const empty: ClockState = {
  membershipId: '0190a000-0000-7000-8000-000000000003',
  jobRoles: [{ id: ROLE, name: 'Server', isDefault: true }],
  open: null,
  today: [],
  tradingDay: '2026-12-22',
};
const start: LocalClock = { state: empty, asOf: t('09:00') };

const refused = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ClockRefused ? e.code : 'other';
  }
  return null;
};

describe('the clock offline', () => {
  it('clocks in, takes a break and clocks out, counting worked and break time', () => {
    let c = applyClock(start, { kind: 'in', jobRoleId: ROLE, id: ENTRY }, t('09:00'));
    expect(c.state.open).toMatchObject({ entryId: ENTRY, jobRoleName: 'Server', workedSeconds: 0 });
    c = applyClock(c, { kind: 'break-start' }, t('12:00'));
    expect(c.state.open).toMatchObject({ onBreakSince: t('12:00'), workedSeconds: 3 * 3600 });
    // While on a break the break time runs, not the worked time.
    expect(clockAt(c, t('12:20')).state.open).toMatchObject({
      workedSeconds: 3 * 3600,
      breakSeconds: 20 * 60,
    });
    c = applyClock(c, { kind: 'break-end' }, t('12:30'));
    c = applyClock(c, { kind: 'out' }, t('17:30'));
    expect(c.state.open).toBeNull();
    expect(c.state.today).toEqual([
      expect.objectContaining({
        entryId: ENTRY,
        clockedOutAt: t('17:30'),
        workedSeconds: 8 * 3600,
        breakSeconds: 30 * 60,
      }),
    ]);
  });

  it('says no like the Relay', () => {
    expect(refused(() => applyClock(start, { kind: 'out' }, t('09:00')))).toBe('NOT_CLOCKED_IN');
    expect(
      refused(() => applyClock(start, { kind: 'in', jobRoleId: null, id: ENTRY }, t('09:00'))),
    ).toBe('NOT_YOUR_JOB_ROLE');
    const c = applyClock(start, { kind: 'in', jobRoleId: ROLE, id: ENTRY }, t('09:00'));
    expect(
      refused(() => applyClock(c, { kind: 'in', jobRoleId: ROLE, id: ENTRY }, t('09:05'))),
    ).toBe('ALREADY_CLOCKED_IN');
    expect(refused(() => applyClock(c, { kind: 'break-end' }, t('09:05')))).toBe('NOT_ON_BREAK');
    const onBreak = applyClock(c, { kind: 'break-start' }, t('10:00'));
    expect(refused(() => applyClock(onBreak, { kind: 'break-start' }, t('10:05')))).toBe(
      'ON_BREAK',
    );
  });
});
