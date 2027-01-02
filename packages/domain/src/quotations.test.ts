import { describe, expect, it } from 'vitest';
import { newId } from './ids';
import {
  lastSent,
  newQuotationSchema,
  publicQuotationSchema,
  QUOTATION_PATH,
  quotationNo,
  quotationState,
  unsent,
  type QuotationVersion,
} from './quotations';
import { RESERVED_SLUGS } from './storefront';

describe('quotationState', () => {
  const at = (
    lastDay: string | null,
    answer: 'yes' | 'no' | null,
    status: 'draft' | 'sent' | 'withdrawn' | 'discarded' = 'sent',
  ) => quotationState({ status, lastDay, answer }, '2027-02-04');

  it('waits until its last day is over; an answer stays an answer', () => {
    expect(at('2027-02-04', null)).toBe('waiting');
    expect(at('2027-02-03', null)).toBe('ended');
    expect(at('2027-02-03', 'yes')).toBe('accepted');
    expect(at('2027-02-03', 'no')).toBe('declined');
  });

  it('says nothing of answers for one that is not out', () => {
    expect(at(null, null, 'draft')).toBe('draft');
    expect(at('2027-02-04', null, 'withdrawn')).toBe('withdrawn');
    expect(at(null, null, 'discarded')).toBe('discarded');
  });
});

describe('quotations', () => {
  it('has numbers of its own and an address no storefront can take', () => {
    expect(quotationNo(8)).toBe('QUO-000008');
    expect(RESERVED_SLUGS.has(QUOTATION_PATH)).toBe(true);
  });

  it('knows what the customer has and what waits to be sent', () => {
    const v = (no: number, sent: boolean) =>
      ({ no, sent: sent ? { byName: 'Ana', at: '' } : null }) as QuotationVersion;
    const q = { versions: [v(3, false), v(2, true), v(1, true)] };
    expect([lastSent(q)?.no, unsent(q)?.no]).toEqual([2, 3]);
    expect(unsent({ versions: [v(1, true)] })).toBeNull();
  });

  it('needs a heading and a line', () => {
    const form = { id: newId(), customerId: newId(), locationId: newId(), title: ' ', lines: [] };
    const r = newQuotationSchema.safeParse(form);
    expect(r.error?.issues.map((i) => i.path[0]).sort()).toEqual(['lines', 'title']);
  });

  it('lets nothing out that is not listed', () => {
    const replaced = { state: 'replaced', seller: 'Nonna', number: 'QUO-000001' };
    expect(publicQuotationSchema.safeParse(replaced).success).toBe(true);
    expect(publicQuotationSchema.safeParse({ ...replaced, customerId: 'x' }).success).toBe(false);
  });
});
