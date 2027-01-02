import { expect, it } from 'vitest';
import { hoursText, secondsOf } from './leave-hours';

it('reads hours as they are typed and shows them again', () => {
  expect(secondsOf('8')).toBe(28_800);
  expect(secondsOf(' 7,5 ')).toBe(27_000);
  expect(hoursText(secondsOf('7.25')!)).toBe('7.25');
  for (const bad of ['', '0', '-1', 'eight', '1.234']) expect(secondsOf(bad)).toBeNull();
});
