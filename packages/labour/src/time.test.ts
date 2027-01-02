import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { breakSeconds, checks, workedSeconds, type TimeEntry } from './time';

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 21, h, m)).toISOString();
const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({
  clockedInAt: at(11),
  clockedOutAt: at(19),
  breaks: [],
  ...over,
});

describe('workedSeconds', () => {
  it('is the span less unpaid breaks; paid breaks count as work', () => {
    expect(workedSeconds(entry(), at(23))).toBe(8 * 3600);
    expect(
      workedSeconds(
        entry({
          breaks: [
            { startedAt: at(14), endedAt: at(14, 30), paid: false },
            { startedAt: at(16), endedAt: at(16, 10), paid: true },
          ],
        }),
        at(23),
      ),
    ).toBe(7.5 * 3600);
  });

  it('counts an open entry and an open break up to now', () => {
    const open = entry({
      clockedOutAt: null,
      breaks: [{ startedAt: at(14), endedAt: null, paid: false }],
    });
    expect(workedSeconds(open, at(14, 20))).toBe(3 * 3600);
    expect(breakSeconds(open, at(14, 20))).toBe(20 * 60);
  });

  it('takes an automatic break only from a long shift with no clocked break', () => {
    const policy = { autoBreakMinutes: 30, autoBreakAfterMinutes: 360 };
    expect(workedSeconds(entry(), at(23), policy)).toBe(7.5 * 3600);
    expect(workedSeconds(entry({ clockedOutAt: at(16) }), at(23), policy)).toBe(5 * 3600);
    expect(
      workedSeconds(
        entry({ breaks: [{ startedAt: at(14), endedAt: at(14, 10), paid: false }] }),
        at(23),
        policy,
      ),
    ).toBe(7 * 3600 + 50 * 60);
  });

  it('refuses a clock out before the clock in', () => {
    expect(() => workedSeconds(entry({ clockedOutAt: at(10) }), at(23))).toThrow('before');
  });

  it('never more than the span, never negative, breaks counted once however they overlap', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 600 }),
        fc.array(
          fc.record({
            start: fc.integer({ min: -60, max: 700 }),
            length: fc.integer({ min: 0, max: 200 }),
            paid: fc.boolean(),
          }),
          { maxLength: 6 },
        ),
        (minutes, bs) => {
          const out = new Date(Date.parse(at(11)) + minutes * 60_000).toISOString();
          const e = entry({
            clockedOutAt: out,
            breaks: bs.map((b) => ({
              startedAt: new Date(Date.parse(at(11)) + b.start * 60_000).toISOString(),
              endedAt: new Date(Date.parse(at(11)) + (b.start + b.length) * 60_000).toISOString(),
              paid: b.paid,
            })),
          });
          const w = workedSeconds(e, out);
          expect(w).toBeGreaterThanOrEqual(0);
          expect(w + breakSeconds(e, out)).toBe(minutes * 60);
        },
      ),
    );
  });
});

describe('checks', () => {
  it('flags a long shift without a break, an entry left open and a short rest', () => {
    expect(checks(entry(), at(23))).toEqual(['no_break']);
    expect(
      checks(entry(), at(23), { policy: { autoBreakMinutes: 30, autoBreakAfterMinutes: 360 } }),
    ).toEqual([]);
    expect(checks(entry({ clockedOutAt: at(15) }), at(23))).toEqual([]);
    const open = entry({
      clockedInAt: at(1),
      clockedOutAt: null,
      breaks: [{ startedAt: at(5), endedAt: at(5, 30), paid: false }],
    });
    expect(checks(open, at(18))).toEqual(['still_open']);
    const late = entry({ clockedInAt: at(16), clockedOutAt: at(20) });
    expect(
      checks(late, at(23), { previous: entry({ clockedInAt: at(2), clockedOutAt: at(10) }) }),
    ).toEqual(['short_rest']);
  });
});
