import type { CardSettlementInput } from '@tably/domain';

/** One payout as Tably records it, whatever it was read from. */
export interface SettlementRecord {
  locationId: string;
  source: string;
  paidOn: string;
  from: string;
  to: string;
  grossMinor: number;
  feesMinor: number;
  reference: string | null;
}

/**
 * Where card payouts come from. Today they are typed in HQ; a processor's payout file becomes a second source with its
 * own parser, and nothing after `read` changes (plan §6).
 */
export interface SettlementSource<Input> {
  readonly key: string;
  read(input: Input): SettlementRecord[];
}

export const manualSettlements: SettlementSource<CardSettlementInput> = {
  key: 'manual',
  read: (s) => [
    {
      locationId: s.locationId,
      source: 'manual',
      paidOn: s.paidOn,
      from: s.from,
      to: s.to,
      grossMinor: s.grossMinor,
      feesMinor: s.feesMinor,
      reference: s.reference || null,
    },
  ],
};
