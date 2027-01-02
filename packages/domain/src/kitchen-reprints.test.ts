import { describe, expect, it } from 'vitest';
import {
  kitchenReprintSchema,
  reprintInputSchema,
  reprintKind,
  reprintPlace,
  reprintsSummary,
  type KitchenReprintsReport,
} from './kitchen-reprints';

const row = (byName: string, hadNotPrinted: boolean) =>
  ({ byName, hadNotPrinted }) as KitchenReprintsReport['rows'][number];

describe('kitchen reprints', () => {
  it('counts by person, most first, and adds up', () => {
    const s = reprintsSummary([
      row('Marco', false),
      row('Ana', true),
      row('Marco', false),
      row('Ana', true),
      row('Priya', false),
    ]);
    expect(s).toEqual({
      printed: 5,
      hadPrinted: 3,
      late: 2,
      byPerson: [
        { name: 'Marco', hadPrinted: 2, late: 0 },
        { name: 'Ana', hadPrinted: 0, late: 2 },
        { name: 'Priya', hadPrinted: 1, late: 0 },
      ],
    });
  });

  it('says what the paper was and where it was asked for', () => {
    expect([reprintKind(row('A', true)), reprintKind(row('A', false))]).toEqual([
      'Printed late',
      'Reprint',
    ]);
    expect([reprintPlace({ tabletName: null }), reprintPlace({ tabletName: 'Bar' })]).toEqual([
      'Venue PC',
      'Bar',
    ]);
  });

  it('needs a reason, and carries no notes or guest', () => {
    expect(reprintInputSchema.safeParse({ reason: '  ' }).success).toBe(false);
    expect(Object.keys(kitchenReprintSchema.shape).sort()).toEqual([
      'hadNotPrinted',
      'id',
      'items',
      'orderId',
      'orderNumber',
      'reason',
      'source',
      'stationName',
      'tableName',
      'tabletName',
      'ticketId',
    ]);
  });
});
