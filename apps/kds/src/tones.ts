import type { TicketTone } from './board';

export const TONE: Record<
  TicketTone,
  { card: string; header: string; timer: string; bump: string }
> = {
  late: {
    card: 'border-danger',
    header: 'bg-danger-soft',
    timer: 'text-danger',
    bump: 'bg-danger hover:bg-danger/90',
  },
  warn: {
    card: 'border-warning',
    header: 'bg-warning-soft',
    timer: 'text-warning',
    bump: 'bg-primary hover:bg-primary/90',
  },
  fresh: {
    card: 'border-info',
    header: 'bg-info-soft',
    timer: 'text-info',
    bump: 'bg-primary hover:bg-primary/90',
  },
  normal: {
    card: 'border-border',
    header: 'bg-muted',
    timer: 'text-foreground',
    bump: 'bg-primary hover:bg-primary/90',
  },
};
