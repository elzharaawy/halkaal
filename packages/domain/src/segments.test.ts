import { describe, expect, it } from 'vitest';
import { inSegment, NO_RULES, SEGMENT_IDEAS, segmentRulesSchema, segmentText } from './segments';

const today = '2026-12-25';
const facts = { since: '2026-01-01', visits: 3, spentMinor: 9_000, lastVisitOn: '2026-10-26' };

describe('customer segments', () => {
  it('counts days back from today, today included', () => {
    const last = (lastVisit: 'within' | 'not_within', lastVisitDays: number) =>
      inSegment({ ...NO_RULES, lastVisit, lastVisitDays }, facts, today);
    // Oct 26 is 60 days before Dec 25.
    expect([last('within', 61), last('within', 60)]).toEqual([true, false]);
    expect([last('not_within', 61), last('not_within', 60)]).toEqual([false, true]);
  });

  it('counts somebody who never came from the day they were added', () => {
    const never = { ...facts, visits: 0, spentMinor: 0, lastVisitOn: null, since: '2026-12-20' };
    const rules = { ...NO_RULES, lastVisit: 'not_within', lastVisitDays: 30 } as const;
    expect(inSegment(rules, never, today)).toBe(false);
    expect(inSegment(rules, { ...never, since: '2026-01-01' }, today)).toBe(true);
  });

  it('says its rules in words', () => {
    expect(SEGMENT_IDEAS.map((s) => segmentText(s.rules))).toEqual([
      '4 or more visits in the last 90 days',
      'Spent $500.00 or more in the last 365 days',
      '1 or more visits · not seen for 60 days',
    ]);
    expect(
      segmentText({ ...NO_RULES, minVisits: 1, maxVisits: 1, maxSpentMinor: 2_000, periodDays: 7 }),
    ).toBe('1 visit and spent $20.00 or less in the last 7 days');
    const words = (rules: object) => segmentText({ ...NO_RULES, ...rules });
    expect(words({ maxVisits: 0 })).toBe('0 visits');
    expect(words({ maxVisits: 1 })).toBe('1 or fewer visits');
    expect(words({ maxVisits: 3, periodDays: 30 })).toBe('3 or fewer visits in the last 30 days');
    expect(words({ minVisits: 0, maxVisits: 0 })).toBe('0 visits');
    for (const s of SEGMENT_IDEAS) segmentRulesSchema.parse(s.rules);
  });
});
