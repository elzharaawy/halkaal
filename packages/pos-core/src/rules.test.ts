import { describe, expect, it } from 'vitest';
import { PosError } from './errors';
import {
  checkCancel,
  checkChange,
  checkEditable,
  checkNewOrder,
  checkVoidable,
  removalOf,
  requireReason,
  ticketsToSend,
} from './rules';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PosError) return `${e.statusCode} ${e.code}`;
    throw e;
  }
  return 'ok';
};

describe('order rules', () => {
  it('needs a table for dine-in and none for takeaway', () => {
    expect(code(() => checkNewOrder({ type: 'dine_in' }))).toBe('400 TABLE_REQUIRED');
    expect(code(() => checkNewOrder({ type: 'takeaway', tableId: 'x' }))).toBe('400 INVALID_ORDER');
    expect(code(() => checkNewOrder({ type: 'dine_in', tableId: 'x' }))).toBe('ok');
  });

  it('a delivery has no table and needs to know where it goes; no other order does', () => {
    const delivery = { name: 'Lucia Rossi', phone: '212 555 0100', address: '5 Bank Street' };
    const say = (o: Parameters<typeof checkNewOrder>[0]) => code(() => checkNewOrder(o));
    expect(say({ type: 'delivery', delivery })).toBe('ok');
    expect(say({ type: 'delivery', delivery, tableId: 'x' })).toBe('400 INVALID_ORDER');
    expect(say({ type: 'delivery' })).toBe('400 DELIVERY_DETAILS_REQUIRED');
    expect(say({ type: 'takeaway', delivery })).toBe('400 NOT_A_DELIVERY');
    expect(say({ type: 'dine_in', tableId: 'x', delivery })).toBe('400 NOT_A_DELIVERY');
  });

  it('changes only open orders at the version the client saw', () => {
    expect(code(() => checkChange({ status: 'paid', version: 3 }, 3))).toBe('409 ORDER_CLOSED');
    expect(code(() => checkChange({ status: 'open', version: 3 }, 2))).toBe('409 VERSION_CONFLICT');
    expect(code(() => checkChange({ status: 'open', version: 3 }))).toBe('ok');
  });

  it('edits new lines, deletes new lines, voids sent lines with a reason', () => {
    expect(code(() => checkEditable({ status: 'sent' }))).toBe('409 LINE_SENT');
    expect(removalOf({ status: 'pending' })).toBe('delete');
    expect(removalOf({ status: 'sent' })).toBe('void');
    expect(code(() => removalOf({ status: 'void' }))).toBe('409 LINE_VOID');
    expect(code(() => requireReason(''))).toBe('400 REASON_REQUIRED');
    expect(code(() => checkVoidable({ status: 'pending' }))).toBe('409 LINE_PENDING');
    expect(code(() => checkVoidable({ status: 'sent' }))).toBe('ok');
  });

  it('makes one ticket per station for the pending lines', () => {
    expect(
      ticketsToSend([
        { id: 'a', status: 'pending', stationId: 'k' },
        { id: 'b', status: 'sent', stationId: 'k' },
        { id: 'c', status: 'pending', stationId: null },
        { id: 'd', status: 'pending', stationId: 'k' },
      ]),
    ).toEqual([
      { stationId: 'k', lineIds: ['a', 'd'] },
      { stationId: null, lineIds: ['c'] },
    ]);
    expect(code(() => ticketsToSend([{ id: 'b', status: 'sent', stationId: 'k' }]))).toBe(
      '400 NOTHING_TO_SEND',
    );
  });

  it('never cancels a paid order; a sent one needs orders:void', () => {
    expect(code(() => checkCancel({ hasPayments: true, hasSent: false }))).toBe('409 HAS_PAYMENTS');
    expect(checkCancel({ hasPayments: false, hasSent: true })).toEqual({
      needsVoidPermission: true,
    });
  });
});
