import {
  CANT_MAKE_REASON,
  newId,
  type CantMake,
  type KitchenLine,
  type KitchenTicket,
} from '@tably/domain';
import { useState } from 'react';
import { Button } from '../components/button';
import { ChoiceTrack } from '../components/choice';
import { Input, Label } from '../components/input';
import { Modal, ModalContent, ModalFooter } from '../components/modal';
import { ticketTitle } from './board';

/** "Can't make this": tells the waiter, who answers on the till. The item stays on the bill until then. */
export function CantMakeDialog({
  item,
  cutOff,
  maySellOut,
  onClose,
  onAsk,
}: {
  item: { ticket: KitchenTicket; line: KitchenLine } | null;
  cutOff: boolean;
  /** Without it the item is only asked about, and stays on the menu. */
  maySellOut: boolean;
  onClose: () => void;
  onAsk: (ticket: KitchenTicket, line: KitchenLine, ask: CantMake) => void;
}) {
  return (
    <Modal open={item !== null} onOpenChange={(open) => !open && onClose()}>
      {item ? (
        <ModalContent
          title="Can’t make this"
          description={`${item.line.quantity}× ${item.line.name} · ${ticketTitle(item.ticket)}. The waiter is asked. It stays on the bill until they answer.`}
          className="max-w-70"
        >
          <Form
            key={item.line.id}
            name={item.line.name}
            cutOff={cutOff}
            maySellOut={maySellOut}
            onCancel={onClose}
            onAsk={(ask) => {
              onAsk(item.ticket, item.line, ask);
              onClose();
            }}
          />
        </ModalContent>
      ) : null}
    </Modal>
  );
}

function Form({
  name,
  cutOff,
  maySellOut,
  onCancel,
  onAsk,
}: {
  name: string;
  cutOff: boolean;
  maySellOut: boolean;
  onCancel: () => void;
  onAsk: (ask: CantMake) => void;
}) {
  // Made once with the dialog: tapped twice, it is one request.
  const [id] = useState(newId);
  const [why, setWhy] = useState<'sold_out' | 'other'>('sold_out');
  const [typed, setTyped] = useState('');
  /** Null: as the reason suggests, until somebody chooses. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const soldOut = maySellOut && (chosen ?? why === 'sold_out');
  const reason = why === 'sold_out' ? CANT_MAKE_REASON : typed.trim();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason && !cutOff) onAsk({ id, reason, soldOut });
      }}
    >
      <div className="flex flex-col gap-0.5">
        <span id="cant-make-why" className="text-body font-medium">
          Reason
        </span>
        <ChoiceTrack
          labelledBy="cant-make-why"
          value={why}
          onChange={setWhy}
          options={[
            { value: 'sold_out', label: CANT_MAKE_REASON },
            { value: 'other', label: 'Another reason' },
          ]}
          className="h-7"
        />
      </div>
      {why === 'other' ? (
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="cant-make-reason">Say why</Label>
          <Input
            id="cant-make-reason"
            autoFocus
            maxLength={200}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="h-7 text-body-lg"
          />
        </div>
      ) : null}
      {maySellOut ? (
        <label className="flex min-h-7 cursor-pointer items-center gap-1 text-body-lg">
          <input
            type="checkbox"
            checked={soldOut}
            onChange={(e) => setChosen(e.target.checked)}
            className="size-2.5 accent-primary"
          />
          <span>Mark {name} as sold out, so nobody orders another</span>
        </label>
      ) : null}
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="lg" disabled={!reason || cutOff}>
          Tell the waiter
        </Button>
      </ModalFooter>
    </form>
  );
}
