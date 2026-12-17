import { Input, Label } from '@tably/ui';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { NavLink } from 'react-router';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}

/** Label + control + hint, wired for accessibility. */
export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-0.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function TextField({
  label,
  id,
  hint,
  ...props
}: ComponentProps<typeof Input> & { label: string; id: string; hint?: string }) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input id={id} name={props.name ?? id} {...props} />
    </Field>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md bg-danger/10 px-1.5 py-1 text-sm text-danger">
      {message}
    </p>
  );
}

/** Result shape returned by every HQ action. */
export type ActionResult =
  { ok: true; message?: string; code?: string } | { ok: false; error: string };

export const fail = (error: string): ActionResult => ({ ok: false, error });

/** Dialog open state that closes itself when the form's action reports success. */
export function useDialogState(result: ActionResult | undefined) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  return [open, setOpen] as const;
}

/** Sub-navigation shared by the menu builder screens. */
export function MenuTabs() {
  const tabs = [
    { to: '/menu', label: 'Items', end: true },
    { to: '/menu/modifiers', label: 'Modifiers', end: false },
    { to: '/menu/setup', label: 'Categories & tax', end: false },
  ];
  return (
    <nav aria-label="Menu sections" className="flex gap-1 border-b">
      {tabs.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.end}
          className={({ isActive }) =>
            `-mb-px border-b-2 px-1.5 py-1 text-sm font-medium ${
              isActive
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`
          }
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}
