import type { StockItem, SupplierBill } from '@tably/domain';
import { Button, Modal, ModalClose, ModalContent, ModalFooter, ModalTrigger } from '@tably/ui';
import { FileMinus, HandCoins } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import { formatMoney, toMajor } from '../lib/money';
import { COUNT_UNIT } from '../lib/quantity';
import {
  Field,
  FormError,
  TextField,
  useDialogState,
  useRecordId,
  type ActionResult,
} from './bits';
import { PlaceField, type PlaceChoice } from './storage-places';
import { selectClass } from './po-form';

/** Both post to the page's own action, which hands them to `settleBill` (`lib/bills.server.ts`). */
type Size = 'sm' | 'md';

export function PayDialog({ bill, size = 'sm' }: { bill: SupplierBill; size?: Size }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size={size} variant={size === 'sm' ? 'outline' : 'primary'}>
          <HandCoins aria-hidden /> Pay
        </Button>
      </ModalTrigger>
      <ModalContent title={`Pay ${bill.supplierName}`}>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="pay" />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="billId" value={bill.id} />
          <p className="text-body text-muted-foreground">
            {formatMoney(bill.balanceMinor)} is still owed on this bill.
          </p>
          <TextField
            id={`pay-amount-${bill.id}`}
            name="amount"
            label="Amount"
            inputMode="decimal"
            defaultValue={toMajor(bill.balanceMinor)}
            required
          />
          <Field label="Paid from" htmlFor={`pay-method-${bill.id}`}>
            <select id={`pay-method-${bill.id}`} name="method" className={selectClass}>
              <option value="bank">Bank</option>
              <option value="cash">Cash drawer (a paid-out in the open shift)</option>
            </select>
          </Field>
          <TextField id={`pay-ref-${bill.id}`} name="reference" label="Reference (optional)" />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Paying…' : 'Record payment'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export function CreditDialog({
  bill,
  items,
  places,
  size = 'sm',
}: {
  bill: SupplierBill;
  items: StockItem[];
  places: PlaceChoice[];
  size?: Size;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  const onBill = items.filter((i) => bill.stockItemIds.includes(i.id));
  const [itemId, setItemId] = useState(onBill[0]?.id ?? '');
  const item = onBill.find((i) => i.id === itemId);
  const lines = bill.lines.filter((l) => l.id !== null && l.creditedMinor < l.totalMinor);
  const [lineId, setLineId] = useState(lines[0]?.id ?? '');
  const line = lines.find((l) => l.id === lineId) ?? lines[0];
  const upTo = Math.min(bill.balanceMinor, line ? line.totalMinor - line.creditedMinor : Infinity);
  const unit = item ? (COUNT_UNIT[item.baseUnit] === 'l' ? 'L' : COUNT_UNIT[item.baseUnit]) : '';
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size={size} variant={size === 'sm' ? 'ghost' : 'outline'}>
          <FileMinus aria-hidden /> Credit note
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Credit note from ${bill.supplierName}`}
        description={
          bill.kind === 'goods'
            ? 'It lowers what this bill owes. Goods sent back leave stock at their cost; a price allowance lowers the value of what is still on hand (on stock already used it lowers cost of sales).'
            : 'It lowers what this bill owes, and the account of the line it is for.'
        }
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="credit" />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="billId" value={bill.id} />
          <input type="hidden" name="baseUnit" value={item?.baseUnit ?? ''} />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id={`credit-amount-${bill.id}`}
              name="amount"
              label="Amount"
              inputMode="decimal"
              hint={`Up to ${formatMoney(upTo)}`}
              required
            />
            <TextField
              id={`credit-number-${bill.id}`}
              name="creditNumber"
              label="Credit note no. (optional)"
            />
          </div>
          <TextField
            id={`credit-reason-${bill.id}`}
            name="reason"
            label="Reason"
            required
            maxLength={200}
          />
          {lines.length > 0 ? (
            <Field label="Line" htmlFor={`credit-line-${bill.id}`}>
              <select
                id={`credit-line-${bill.id}`}
                name="billLineId"
                className={selectClass}
                value={line?.id ?? undefined}
                onChange={(e) => setLineId(e.target.value)}
              >
                {lines.map((l) => (
                  <option key={l.id} value={l.id!}>
                    {l.lineNo}. {l.description} ({l.accountCode} {l.accountName})
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {bill.kind === 'goods' ? (
            <div className="grid grid-cols-2 gap-2">
              <Field label="Stock item" htmlFor={`credit-item-${bill.id}`}>
                <select
                  id={`credit-item-${bill.id}`}
                  name="stockItemId"
                  className={selectClass}
                  value={itemId}
                  onChange={(e) => setItemId(e.target.value)}
                >
                  {onBill.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </Field>
              <TextField
                id={`credit-qty-${bill.id}`}
                name="quantity"
                label="Sent back (optional)"
                hint={`Blank for a price allowance; a bare number is ${unit}`}
                inputMode="decimal"
              />
              <PlaceField places={places} id={`credit-place-${bill.id}`} label="Sent back from" />
            </div>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Record credit note
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
