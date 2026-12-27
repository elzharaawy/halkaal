import {
  costUnitLabel,
  formatQuantity,
  INVENTORY_ACCOUNT,
  STOCK_CATEGORIES,
  type StockBaseUnit,
  type StockCategory,
} from '@tably/domain';
import { Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@tably/ui';
import { useState } from 'react';
import { CATEGORY_LABEL } from '../lib/quantity';
import { Field, TextField, usePermissions } from './bits';

/* The fields the "New stock item" form and an item's own page share. */

/** An account Tably chooses: shown like a field, but nobody types in it. */
export function AccountField({
  id,
  label,
  code,
  name,
  hint,
}: {
  id: string;
  label: string;
  code: string;
  name: string;
  hint: string;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input id={id} readOnly value={`${code} - ${name}`} className="bg-muted" />
    </Field>
  );
}

export function InventoryAccountField({ id, type }: { id: string; type: StockCategory }) {
  return (
    <AccountField
      id={id}
      label="Inventory account"
      code={INVENTORY_ACCOUNT[type]}
      name={`Inventory - ${type}`}
      hint="Chosen by the type. The value of this item's stock is on it."
    />
  );
}

export function TypeField({
  id,
  value,
  onChange,
  hint,
}: {
  id: string;
  value: StockCategory;
  onChange: (type: StockCategory) => void;
  hint: string;
}) {
  return (
    <Field label="Type" htmlFor={id} hint={hint}>
      <Select name="category" value={value} onValueChange={(v) => onChange(v as StockCategory)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {STOCK_CATEGORIES.map((c) => (
            <SelectItem key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

const NONE = 'none';
const NEW = 'new';

/** One of the business's own categories, none, or a new one for people who may add it. */
export function CategoryField({
  id,
  hint,
  categories,
  current = null,
}: {
  id: string;
  hint: string;
  categories: readonly { id: string; name: string; isActive: boolean }[];
  current?: string | null;
}) {
  const [choice, setChoice] = useState(current ?? NONE);
  const [typed, setTyped] = useState('');
  const canAdd = usePermissions().includes('inventory:categories');
  return (
    <Field label="Category" htmlFor={id} hint={hint}>
      <input
        type="hidden"
        name="categoryId"
        value={choice === NONE || choice === NEW ? '' : choice}
      />
      <Select value={choice} onValueChange={setChoice}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>No category</SelectItem>
          {categories
            .filter((c) => c.isActive || c.id === current)
            .map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.isActive ? c.name : `${c.name} (archived)`}
              </SelectItem>
            ))}
          {canAdd ? <SelectItem value={NEW}>New category…</SelectItem> : null}
        </SelectContent>
      </Select>
      {choice === NEW ? (
        <Input
          id={`${id}-new`}
          name="newCategory"
          aria-label="New category"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          maxLength={40}
          required
        />
      ) : null}
    </Field>
  );
}

/** One of the names the business already uses, none, or a new one typed here. */
export function NameListField({
  id,
  name,
  label,
  hint,
  names,
  none,
  add,
  defaultValue,
}: {
  id: string;
  name: string;
  label: string;
  hint: string;
  names: readonly string[];
  /** What no name is called ("Uncategorized"), and the choice that adds one. */
  none: string;
  add: string;
  defaultValue?: string | null;
}) {
  const [choice, setChoice] = useState(defaultValue ? `name:${defaultValue}` : NONE);
  const [typed, setTyped] = useState('');
  const value = choice === NONE ? '' : choice === NEW ? typed : choice.slice('name:'.length);
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input type="hidden" name={name} value={value} />
      <Select value={choice} onValueChange={setChoice}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{none}</SelectItem>
          {names.map((n) => (
            <SelectItem key={n} value={`name:${n}`}>
              {n}
            </SelectItem>
          ))}
          <SelectItem value={NEW}>{add}</SelectItem>
        </SelectContent>
      </Select>
      {choice === NEW ? (
        <Input
          id={`${id}-new`}
          aria-label={add.replace('…', '')}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          maxLength={40}
          required
        />
      ) : null}
    </Field>
  );
}

/** The storage areas in use, in name order (archived items' too: nothing is lost). */
export const namesInUse = (values: readonly (string | null)[]): string[] =>
  [...new Set(values.filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b));

export function ReorderAndMaximum({
  id,
  base,
  parMilli = null,
  maxMilli = null,
}: {
  id: string;
  base: StockBaseUnit;
  parMilli?: number | null;
  maxMilli?: number | null;
}) {
  const unit = costUnitLabel(base);
  const bare = base === 'each' ? '' : ` A number alone is ${unit}.`;
  const shown = (milli: number | null) => (milli === null ? '' : formatQuantity(milli, base));
  return (
    <>
      <TextField
        id={`${id}-par`}
        name="par"
        label="Reorder level"
        placeholder="No alert"
        hint={`Low stock is flagged below this level. Leave blank for no alert.${bare}`}
        inputMode="decimal"
        defaultValue={shown(parMilli)}
      />
      <TextField
        id={`${id}-max`}
        name="max"
        label="Maximum stock"
        placeholder="No maximum"
        hint="Shows “Over maximum” when there is more than this. Leave blank for no maximum."
        inputMode="decimal"
        defaultValue={shown(maxMilli)}
      />
    </>
  );
}
