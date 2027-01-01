import type { Lane, TicketTone } from './board';

/** How long a ticket waits, as the heading of its card. Said in words too. `older`: from an earlier day. */
export const TONE: Record<
  TicketTone | 'older',
  { header: string; timer: string; word: string | null }
> = {
  older: { header: 'border-b bg-muted', timer: 'text-warning', word: 'Earlier day' },
  late: { header: 'bg-danger-soft', timer: 'text-danger', word: 'Over target' },
  warn: { header: 'bg-warning-soft', timer: 'text-warning', word: 'Approaching' },
  normal: { header: 'border-b', timer: 'text-foreground', word: null },
};

export const LANE: Record<
  Lane,
  { no: string; title: string; text: string; button: string; mark: string; action: string }
> = {
  start: {
    no: '01',
    title: 'Start cooking',
    text: 'Waiting to be started',
    button: 'Start cooking',
    mark: 'bg-info-soft text-info',
    action: 'border border-info bg-info-soft text-foreground hover:bg-info-soft/80',
  },
  cooking: {
    no: '02',
    title: 'Cooking',
    text: 'In progress',
    button: 'Finish cooking',
    mark: 'bg-primary-soft text-primary',
    action: 'bg-primary text-on-primary hover:bg-primary-hover',
  },
  finish: {
    no: '03',
    title: 'Finish',
    text: 'Ready to bump',
    button: 'Bump ticket',
    mark: 'bg-success-soft text-success',
    action: 'border border-success bg-success-soft text-foreground hover:bg-success-soft/80',
  },
};
