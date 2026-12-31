import type { BadgeTone } from './badge';

/** How far an item is, on the kitchen screen and on the till. Amber and red stay for how long something waits. */
export const kitchenStateTone: Record<'sent' | 'preparing' | 'ready' | 'served', BadgeTone> = {
  sent: 'info',
  preparing: 'primary',
  ready: 'success',
  served: 'neutral',
};
