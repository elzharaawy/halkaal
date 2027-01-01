import { Slot } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

/** Underline tabs for page sections (design: "Tabs"). Items are usually router links. They scroll sideways where they do not fit. */
export function TabNav({
  className,
  label,
  ...props
}: React.HTMLAttributes<HTMLElement> & { label: string }) {
  return (
    <nav
      aria-label={label}
      className={cn(
        'flex gap-3 border-b max-xl:overflow-x-auto max-xl:overflow-y-hidden max-xl:[&>*]:mb-0',
        className,
      )}
      {...props}
    />
  );
}

/** Tab link classes, for router links that report their own active state. */
export const tabNavItemClass =
  '-mb-px flex h-5 shrink-0 items-center whitespace-nowrap border-b-2 border-transparent text-body-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
export const tabNavItemActiveClass = 'border-primary font-medium text-primary';

export interface TabNavItemProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  active?: boolean;
  asChild?: boolean;
}

export const TabNavItem = React.forwardRef<HTMLAnchorElement, TabNavItemProps>(
  ({ className, active = false, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot.Root : 'a';
    return (
      <Comp
        ref={ref}
        aria-current={active ? 'page' : undefined}
        className={cn(tabNavItemClass, active && tabNavItemActiveClass, className)}
        {...props}
      />
    );
  },
);
TabNavItem.displayName = 'TabNavItem';

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
}

export interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** lg = touch size for the terminal. */
  size?: 'md' | 'lg';
  className?: string;
}

/** Compact filter switch on a muted track (design: "Segmented control"). Renders as tabs. */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  size = 'md',
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('inline-flex gap-0.5 rounded-lg bg-muted p-0.5', className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-md text-muted-foreground transition-colors hover:text-foreground',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
            'aria-selected:bg-surface aria-selected:font-medium aria-selected:text-foreground aria-selected:shadow-sm',
            size === 'lg' ? 'h-6 px-3 text-title-sm' : 'h-4 px-1.5 text-body-sm',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
