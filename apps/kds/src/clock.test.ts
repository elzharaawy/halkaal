import { expect, it } from 'vitest';
import { clock } from './clock';

it('shows the time at the venue, whatever the tablet’s own time zone is set to', () => {
  const at = Date.parse('2027-01-01T21:52:22Z');
  expect(clock(at, 'America/New_York')).toBe('16:52');
  expect(clock(at, 'Asia/Kolkata')).toBe('03:22');
  // A Relay or API from before it was sent: the tablet's own, as before.
  expect(clock(at, undefined)).toMatch(/^\d\d:\d\d$/);
});
