import type { ReactNode } from 'react';

/** One of a few answers, each with a line that says what it does. A radio button to a keyboard and a screen reader. */
export function ChoiceCard({
  name,
  value,
  checked,
  onChoose,
  title,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChoose: () => void;
  title: string;
  children?: ReactNode;
}) {
  return (
    <label className="cursor-pointer">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChoose}
        className="peer sr-only"
      />
      <span className="grid gap-0.5 rounded-lg border bg-surface px-2 py-1.5 hover:bg-muted peer-checked:border-primary peer-checked:bg-primary-soft peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
        <span className="text-body-lg font-semibold">{title}</span>
        {children ? <span className="text-body-sm text-muted-foreground">{children}</span> : null}
      </span>
    </label>
  );
}
