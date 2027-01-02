import { describe, expect, it } from 'vitest';
import { clockOf } from './clock';

const clock = clockOf('America/New_York');
// 2026-12-31 in New York: five hours behind UTC.
const at = (hm: string, day = '2026-12-31') =>
  new Date(Date.parse(`${day}T${hm}:00Z`) + 5 * 3600_000).toISOString();

describe('a stretch of time', () => {
  it('says AM or PM once when both ends share it', () => {
    expect(clock.range(at('16:00'), at('23:00'))).toBe('4:00 – 11:00 PM');
    expect(clock.range(at('08:15'), at('11:30'))).toBe('8:15 – 11:30 AM');
    expect(clock.range(at('12:00'), at('22:00'))).toBe('12:00 – 10:00 PM');
  });

  it('says both when they differ', () => {
    expect(clock.range(at('10:00'), at('17:00'))).toBe('10:00 AM – 5:00 PM');
    expect(clock.range(at('17:00'), at('00:00', '2027-01-01'))).toBe('5:00 PM – 12:00 AM');
  });

  it('says both when the end is another half day: a clock left running until the next morning', () => {
    expect(clock.range(at('09:00'), at('09:30', '2027-01-01'))).toBe('9:00 AM – 9:30 AM');
  });
});

describe('how long ago something was', () => {
  const now = at('18:47');
  it('minutes for the last hour, then the time, then the day too', () => {
    expect(clock.ago(at('18:47'), now)).toBe('just now');
    expect(clock.ago(at('18:42'), now)).toBe('5 min ago');
    expect(clock.ago(at('17:48'), now)).toBe('59 min ago');
    expect(clock.ago(at('17:47'), now)).toBe('5:47 PM');
    expect(clock.ago(at('00:10'), now)).toBe('12:10 AM');
    expect(clock.ago(at('21:14', '2026-12-29'), now)).toBe('Dec 29, 9:14 PM');
  });
  it('a clock a little ahead is now, not the future', () => {
    expect(clock.ago(at('18:49'), now)).toBe('just now');
  });
});

it('a day with its weekday', () => {
  expect(clock.weekday(at('18:47'))).toBe('Thu, Dec 31');
});
