import { describe, expect, it } from 'vitest';
import { compareSpan, dayBefore, dayLabel, spanLabel } from './statements';

describe('statement spans', () => {
  it.each([
    ['2026-11-01', '2026-11-30', 'Nov 2026'],
    ['2026-01-01', '2026-12-31', '2026'],
    ['2026-11-03', '2026-12-02', 'Nov 3 – Dec 2, 2026'],
    ['2025-12-20', '2026-01-05', 'Dec 20, 2025 – Jan 5, 2026'],
  ])('labels %s..%s as %s', (from, to, label) => {
    expect(spanLabel(from, to)).toBe(label);
  });

  it('compares whole months with whole months', () => {
    expect(compareSpan('2026-03-01', '2026-03-31', 'previous')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(compareSpan('2026-01-01', '2026-03-31', 'previous')).toEqual({
      from: '2025-10-01',
      to: '2025-12-31',
    });
  });

  it('compares a month or year so far with the same days before', () => {
    expect(compareSpan('2026-12-01', '2026-12-21', 'previous')).toEqual({
      from: '2026-11-01',
      to: '2026-11-21',
    });
    expect(compareSpan('2026-03-01', '2026-03-30', 'previous')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(compareSpan('2026-01-01', '2026-12-21', 'previous')).toEqual({
      from: '2025-01-01',
      to: '2025-12-21',
    });
  });

  it('keeps month ends when comparing with a leap year', () => {
    expect(compareSpan('2025-02-01', '2025-02-28', 'year')).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    });
  });

  it('compares other spans with the same number of days before, or a year earlier', () => {
    expect(compareSpan('2026-12-15', '2026-12-21', 'previous')).toEqual({
      from: '2026-12-08',
      to: '2026-12-14',
    });
    expect(compareSpan('2024-02-01', '2024-02-29', 'year')).toEqual({
      from: '2023-02-01',
      to: '2023-02-28',
    });
  });

  it('labels days', () => {
    expect(dayLabel('2026-11-30')).toBe('Nov 30, 2026');
    expect(dayBefore('2026-01-01')).toBe('2025-12-31');
  });
});
