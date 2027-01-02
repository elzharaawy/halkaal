import { expect, it } from 'vitest';
import { leaveLeftLabel, salaryLabel } from './staff-bits';

it('what is left of a kind of leave, without saying leave twice', () => {
  expect(leaveLeftLabel('Sick leave')).toBe('Sick left');
  expect(leaveLeftLabel('PTO')).toBe('PTO left');
  expect(leaveLeftLabel('Paid time off')).toBe('Paid time off left');
  expect(leaveLeftLabel('Leave')).toBe('Leave left');
});

it('a salary per year, in whole dollars', () => {
  expect(salaryLabel(5_800_000)).toBe('$58,000 / yr');
});
