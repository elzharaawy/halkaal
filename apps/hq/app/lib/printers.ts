import type { HqPrinters, RelayPrinter } from '@tably/domain';
import type { BadgeTone } from '@tably/ui';

export type PrinterPlace = HqPrinters['locations'][number];

/** How a printer is, as its Relay last said; a Relay out of reach says nothing about now. */
export function printerStatus(
  p: RelayPrinter,
  place: PrinterPlace,
): { tone: BadgeTone; label: string } {
  if (!place.relay?.online) return { tone: 'neutral', label: 'Relay offline' };
  switch (p.state) {
    case 'ready':
      return { tone: 'success', label: 'Ready' };
    case 'paper_low':
      return { tone: 'warning', label: 'Paper low' };
    case 'paper_out':
      return { tone: 'danger', label: 'Out of paper' };
    case 'offline':
      return { tone: 'danger', label: 'Not answering' };
    default:
      return { tone: 'neutral', label: 'Checking' };
  }
}

/** "Receipts, Kitchen": what comes out of it. */
export const printsOf = (p: RelayPrinter, place: PrinterPlace): string =>
  [
    ...(p.receipts ? ['Receipts'] : []),
    ...p.stationIds.map(
      (id) => place.stations.find((s) => s.id === id)?.name ?? 'A removed station',
    ),
  ].join(', ') || 'Nothing yet';

export const needsLook = (p: RelayPrinter) =>
  p.state === 'paper_low' || p.state === 'paper_out' || p.state === 'offline' || p.failed > 0;
