import { describe, expect, it } from 'vitest';
import { heldNotices } from './held-bills';

describe('what the floor says about held bills', () => {
  it('says nothing when there are none, or the answer does not tell', () => {
    expect(heldNotices(null)).toEqual([]);
    expect(heldNotices(undefined)).toEqual([]);
    expect(heldNotices({ compare: 0, conflict: 0 })).toEqual([]);
  });

  it('puts what needs a manager first, and says that the rest opens by itself', () => {
    const [manager, waits] = heldNotices({ compare: 1, conflict: 2 });
    expect(manager).toEqual({
      tone: 'warning',
      text: '2 bills need a manager: Tably and this PC do not agree about them.',
    });
    expect(waits!.tone).toBe('info');
    expect(waits!.text).toBe(
      '1 bill from before this PC was paired again is being compared with Tably. It opens by itself when that is done; new orders work as always.',
    );
    expect(heldNotices({ compare: 3, conflict: 0 })[0]!.text).toMatch(
      /^3 bills from before .* are being compared with Tably\. They open by themselves/,
    );
    expect(heldNotices({ compare: 0, conflict: 1 })[0]!.text).toBe(
      '1 bill needs a manager: Tably and this PC do not agree about it.',
    );
  });
});
