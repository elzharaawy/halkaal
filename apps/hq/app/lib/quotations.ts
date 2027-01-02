import type { QuotationState } from '@tably/domain';
import type { BadgeTone } from '@tably/ui';

export const QUOTATION_TONE: Record<QuotationState, BadgeTone> = {
  draft: 'neutral',
  waiting: 'warning',
  accepted: 'success',
  declined: 'danger',
  ended: 'neutral',
  withdrawn: 'neutral',
  discarded: 'neutral',
};
