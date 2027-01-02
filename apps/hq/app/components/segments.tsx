import { NO_RULES, type Segment, type SegmentRules } from '@tably/domain';
import { Button, Modal, ModalContent, ModalTrigger } from '@tably/ui';
import { useState, type ReactNode } from 'react';
import { useFetcher } from 'react-router';
import { toMajor } from '../lib/money';
import { Field, FormError, TextField, useDialogState, type ActionResult } from './bits';
import { DialogButtons } from './money-bar';
import { selectClass } from './po-form';

const errorOf = (r: ActionResult | undefined) => (r && !r.ok ? r.error : null);

const LAST_VISIT_LABEL: Record<SegmentRules['lastVisit'], string> = {
  any: 'Any time, or never',
  within: 'In the last … days',
  not_within: 'Not seen for … days',
  never: 'Never came',
};

function Fields({ name, rules }: { name: string; rules: SegmentRules }) {
  const [last, setLast] = useState(rules.lastVisit);
  const number = (n: number | null) => (n === null ? '' : String(n));
  const money = (n: number | null) => (n === null ? '' : toMajor(n));
  return (
    <>
      <TextField
        id="segment-name"
        name="name"
        label="Name"
        defaultValue={name}
        maxLength={60}
        autoComplete="off"
        required
      />
      <fieldset className="grid gap-2 rounded-lg border p-2">
        <legend className="px-0.5 text-body font-medium">Visits and spending</legend>
        <TextField
          id="segment-period"
          name="periodDays"
          label="Counted over the last … days"
          hint="Empty: since they were added"
          inputMode="numeric"
          defaultValue={number(rules.periodDays)}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            id="segment-min-visits"
            name="minVisits"
            label="Visits, at least"
            inputMode="numeric"
            defaultValue={number(rules.minVisits)}
          />
          <TextField
            id="segment-max-visits"
            name="maxVisits"
            label="Visits, at most"
            inputMode="numeric"
            defaultValue={number(rules.maxVisits)}
          />
          <TextField
            id="segment-min-spent"
            name="minSpent"
            label="Spent in $, at least"
            inputMode="decimal"
            defaultValue={money(rules.minSpentMinor)}
          />
          <TextField
            id="segment-max-spent"
            name="maxSpent"
            label="Spent in $, at most"
            inputMode="decimal"
            defaultValue={money(rules.maxSpentMinor)}
          />
        </div>
      </fieldset>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Last visit" htmlFor="segment-last">
          <select
            id="segment-last"
            name="lastVisit"
            className={selectClass}
            value={last}
            onChange={(e) => setLast(e.target.value as SegmentRules['lastVisit'])}
          >
            {Object.entries(LAST_VISIT_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {last === 'within' || last === 'not_within' ? (
          <TextField
            id="segment-last-days"
            name="lastVisitDays"
            label="Days"
            inputMode="numeric"
            defaultValue={number(rules.lastVisitDays ?? 60)}
            required
          />
        ) : null}
      </div>
    </>
  );
}

/** A new segment (from an idea, if given), or one to change. */
export function SegmentDialog({
  id,
  segment,
  idea,
  children,
}: {
  /** The segment's, or the business's for a new one. */
  id: string;
  segment?: Pick<Segment, 'name' | 'rules'>;
  idea?: { name: string; rules: SegmentRules };
  children: ReactNode;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const from = segment ?? idea ?? { name: '', rules: NO_RULES };
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>{children}</ModalTrigger>
      <ModalContent
        className="max-w-80"
        title={segment ? `Edit ${segment.name}` : 'New segment'}
        description="Customers who fit every rule are in it, worked out each time you look. Leave a box empty for no rule."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value={segment ? 'edit' : 'add'} />
          <input type="hidden" name="id" value={id} />
          <Fields name={from.name} rules={from.rules} />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>
            {segment ? 'Save' : 'Save segment'}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export function DeleteSegment({ id, name }: { id: string; name: string }) {
  const fetcher = useFetcher<ActionResult>();
  return (
    <Modal>
      <ModalTrigger asChild>
        <Button variant="outline">Delete</Button>
      </ModalTrigger>
      <ModalContent
        title={`Delete ${name}?`}
        description="Only the saved group goes. The customers in it stay as they are."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="delete" />
          <input type="hidden" name="id" value={id} />
          <FormError message={errorOf(fetcher.data)} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Delete segment</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
