import {
  newId,
  REPRINT_REASONS,
  type Order,
  type OrderLine,
  type ReprintResult,
} from '@tably/domain';
import { Button, cn, Input, Modal, ModalContent, ModalFooter } from '@tably/ui';
import { Printer } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from './api';

/** The items of a line's kitchen ticket that are still to be made: what the paper will say. */
export const ticketLines = (order: Pick<Order, 'lines'>, line: OrderLine): OrderLine[] =>
  order.lines.filter((l) => l.ticketId === line.ticketId && l.status === 'sent');

/** What came out, for the line under the order. */
export const printedText = (r: ReprintResult): string =>
  `${r.hadNotPrinted ? 'Printed late' : 'Printed again'}: ${r.printers.join(', ')}`;

/** Print a kitchen ticket again (design `terminal-print-again`): a reason, no manager. Changes nothing on the order. */
export function PrintAgainDialog({
  order,
  line,
  sentAt,
  stationName,
  onClose,
  onPrinted,
}: {
  order: Order;
  line: OrderLine;
  sentAt: string;
  stationName: string | null;
  onClose: () => void;
  onPrinted: (text: string) => void;
}) {
  // The same while the dialog is open: asking again after a lost answer prints once.
  const [commandId] = useState(newId);
  const [choice, setChoice] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = choice === '' ? typed.trim() : choice;
  const print = async () => {
    if (!reason || !line.ticketId) return;
    setBusy(true);
    setError(null);
    try {
      onPrinted(printedText(await api.reprint(order.id, line.ticketId, reason, commandId)));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title="Print the ticket again"
        description={[
          order.tableName ? `Table ${order.tableName}` : 'Takeaway',
          `#${order.orderNumber}`,
          `${stationName ? `${stationName}, sent` : 'Sent'} at ${sentAt}`,
        ].join(' · ')}
      >
        <ul className="grid gap-0.5 rounded-lg bg-muted px-2 py-1.5 text-body-lg">
          {ticketLines(order, line).map((l) => (
            <li key={l.id}>
              {l.quantity} × {l.name}
            </li>
          ))}
        </ul>
        <h3 id="print-again-why" className="text-title-sm font-semibold">
          Why?
        </h3>
        <div role="radiogroup" aria-labelledby="print-again-why" className="grid grid-cols-2 gap-1">
          {[...REPRINT_REASONS, ''].map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={choice === r}
              onClick={() => setChoice(r)}
              className={cn(
                'flex h-7 items-center rounded-lg border-2 px-2 text-left text-body-lg transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                r === '' && 'col-span-2',
                choice === r
                  ? 'border-primary bg-primary-soft'
                  : 'border-border bg-surface hover:bg-muted',
              )}
            >
              {r || 'Another reason…'}
            </button>
          ))}
        </div>
        {choice === '' ? (
          <Input
            aria-label="Reason"
            placeholder="Type the reason"
            value={typed}
            maxLength={100}
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
          />
        ) : null}
        <p className="text-body text-muted-foreground">
          The paper says REPRINT, so nothing is made twice, or PRINTED LATE when it never came out.
          Your name and the reason are kept.
        </p>
        {error ? (
          <p role="alert" className="text-body-lg text-danger">
            {error}
          </p>
        ) : null}
        <ModalFooter>
          <Button variant="outline" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button size="lg" disabled={!reason || busy} onClick={() => void print()}>
            <Printer aria-hidden /> Print again
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
