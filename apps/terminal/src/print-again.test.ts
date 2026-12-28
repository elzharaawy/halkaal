import type { OrderLine } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { printedText, ticketLines } from './print-again';

const line = (id: string, ticketId: string | null, status: string) =>
  ({ id, ticketId, status }) as OrderLine;

describe('printing a kitchen ticket again', () => {
  it('shows the items of that ticket only, without voided ones', () => {
    const lines = [
      line('a', 't1', 'sent'),
      line('b', 't1', 'void'),
      line('c', 't2', 'sent'),
      line('d', null, 'pending'),
      line('e', 't1', 'sent'),
    ];
    expect(ticketLines({ lines }, lines[0]!).map((l) => l.id)).toEqual(['a', 'e']);
  });

  it('says whether it was late, and where it came out', () => {
    expect(printedText({ hadNotPrinted: false, printers: ['Grill', 'Pass'] })).toBe(
      'Printed again: Grill, Pass',
    );
    expect(printedText({ hadNotPrinted: true, printers: ['Grill'] })).toBe('Printed late: Grill');
  });
});
