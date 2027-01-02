import {
  deliveryInputSchema,
  MAX_DELIVERY_ADDRESS,
  MAX_DELIVERY_NAME,
  typedPhoneLabel,
  type Delivery,
} from '@tably/domain';
import { Button, cn, Input, Modal, ModalContent, ModalFooter } from '@tably/ui';
import { useState, type ReactNode } from 'react';
import { ApiError } from './api';

/*
 * Where a delivery goes: a name, a phone number and an address, typed before it is placed and corrected on the open order.
 * They are on the order and its receipt only; the kitchen sees the first name.
 */

type Fields = Record<keyof Delivery, string>;

export function DeliveryDialog({
  delivery,
  name = '',
  onSave,
  onClose,
}: {
  delivery: Delivery | null;
  /** The chosen customer's, to start with. */
  name?: string;
  onSave: (delivery: Delivery) => Promise<void> | void;
  onClose: () => void;
}) {
  const [fields, setFields] = useState<Fields>(delivery ?? { name, phone: '', address: '' });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = deliveryInputSchema.safeParse(fields);
  const problem = (key: keyof Delivery) =>
    tried ? read.error?.issues.find((i) => i.path[0] === key)?.message : undefined;
  const set = (key: keyof Delivery, value: string) => setFields((f) => ({ ...f, [key]: value }));

  const save = async () => {
    setTried(true);
    if (!read.success || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(read.data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the details');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title="Where does it go?"
        description="Printed on the receipt. The kitchen sees the first name only."
        className="max-w-70 gap-1.5"
      >
        <form
          id="delivery"
          noValidate
          className="grid gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="Name" error={problem('name')}>
            {(aria) => (
              <Input
                {...aria}
                autoFocus
                value={fields.name}
                maxLength={MAX_DELIVERY_NAME}
                autoComplete="off"
                onChange={(e) => set('name', e.target.value)}
                className="h-7 text-body-lg"
              />
            )}
          </Field>
          <Field label="Phone" error={problem('phone')}>
            {(aria) => (
              <Input
                {...aria}
                type="tel"
                inputMode="tel"
                value={fields.phone}
                maxLength={30}
                autoComplete="off"
                onChange={(e) => set('phone', e.target.value.replace(/[^+0-9 ().-]/g, ''))}
                className="h-7 text-body-lg"
              />
            )}
          </Field>
          <Field label="Address" error={problem('address')}>
            {(aria) => (
              <textarea
                {...aria}
                rows={3}
                value={fields.address}
                maxLength={MAX_DELIVERY_ADDRESS}
                autoComplete="off"
                onChange={(e) => set('address', e.target.value)}
                className={cn(
                  'w-full resize-none rounded-md border bg-surface px-1.5 py-1 text-body-lg',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                )}
              />
            )}
          </Field>
        </form>
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
            {error}
          </p>
        ) : null}
        <ModalFooter>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="delivery" size="lg" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error: string | undefined;
  children: (aria: { 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = `delivery-${label.toLowerCase()}-error`;
  return (
    <div className="grid gap-0.5">
      <label className="grid gap-0.5 text-body-lg">
        {label}
        {children(error ? { 'aria-invalid': true, 'aria-describedby': id } : {})}
      </label>
      {error ? (
        <p id={id} role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** As it is read back to the guest: "(212) 555-0100 · 5 Bank Street, 2nd floor". */
export const deliveryText = (d: Delivery) =>
  [
    typedPhoneLabel(d.phone),
    d.address
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join(', '),
  ].join(' · ');
