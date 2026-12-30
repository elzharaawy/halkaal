import { ChevronDown } from 'lucide-react';
import { Slot } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';
import { Badge } from './badge';

/** App navigation rail for HQ. Compose with SidebarHeader, SidebarNav, SidebarItem, SidebarFooter. */
export function Sidebar({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <aside
      className={cn(
        'flex h-full w-32 shrink-0 flex-col border-r bg-surface text-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex h-8 items-center gap-1.5 px-2', className)} {...props} />;
}

export const SidebarNav = React.forwardRef<
  HTMLElement,
  React.HTMLAttributes<HTMLElement> & { label?: string }
>(({ className, label = 'Main', ...props }, ref) => (
  <nav
    ref={ref}
    aria-label={label}
    className={cn('flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1', className)}
    {...props}
  />
));
SidebarNav.displayName = 'SidebarNav';

export function SidebarSection({
  title,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { title: string }) {
  return (
    <div className={cn('flex flex-col gap-0.5 pt-1', className)} {...props}>
      <div className="px-1.5 pb-0.5 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </div>
      {children}
    </div>
  );
}

export interface SidebarItemProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  icon?: React.ReactNode;
  active?: boolean;
  /** Render the child (e.g. a router <Link>) with item styles. */
  asChild?: boolean;
}

export const SidebarItem = React.forwardRef<HTMLAnchorElement, SidebarItemProps>(
  ({ className, icon, active = false, asChild = false, children, ...props }, ref) => {
    const Comp = asChild ? Slot.Root : 'a';
    return (
      <Comp
        ref={ref}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex h-5 items-center gap-1.5 rounded-md px-1.5 text-body text-foreground transition-colors',
          'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          'aria-[current=page]:bg-primary-soft aria-[current=page]:font-medium aria-[current=page]:text-primary',
          '[&_svg]:size-2.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground aria-[current=page]:[&_svg]:text-primary',
          className,
        )}
        {...props}
      >
        {asChild ? (
          children
        ) : (
          <>
            {icon}
            <span className="truncate">{children}</span>
          </>
        )}
      </Comp>
    );
  },
);
SidebarItem.displayName = 'SidebarItem';

export interface SidebarGroupProps {
  label: string;
  icon?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  /** The current page is inside: marked while the group is closed. */
  active?: boolean;
  /** Shown while the group is closed, e.g. the sum of the counts inside. */
  badge?: React.ReactNode;
  children: React.ReactNode;
}

/** A group of pages that opens and closes. Whoever renders it keeps one open at a time. Nest one level at most. */
export function SidebarGroup({
  label,
  icon,
  open,
  onToggle,
  active = false,
  badge,
  children,
}: SidebarGroupProps) {
  const id = React.useId();
  return (
    <div className="flex shrink-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onToggle}
        className={cn(
          'flex h-4.5 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-body transition-colors max-lg:h-6',
          'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          '[&_svg]:size-2.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground',
          open && 'font-medium',
          active && !open && 'font-medium text-primary [&_svg]:text-primary',
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {open ? null : badge}
        <ChevronDown
          aria-hidden
          className={cn('!size-2 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open ? (
        <div id={id} className="ml-2.5 flex flex-col border-l pl-1">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** A live count beside a page: the number, and what it counts for screen readers (or shown, with `showUnit`). */
export function SidebarCount({
  count,
  unit,
  showUnit = false,
}: {
  count: number;
  unit: string;
  showUnit?: boolean;
}) {
  return (
    <Badge tone="warning" className="shrink-0 rounded-full tabular-nums">
      {count > 999 ? '999+' : count}{' '}
      <span className={showUnit ? undefined : 'sr-only'}>{unit}</span>
    </Badge>
  );
}

export function SidebarFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1 p-2', className)} {...props} />;
}

/** The narrow sidebar: 72px of module icons (design: "Sidebar rail"). */
export function SidebarRail({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <aside
      className={cn(
        'flex h-full w-9 shrink-0 flex-col items-center border-r bg-surface text-foreground',
        className,
      )}
      {...props}
    />
  );
}

/** One icon of the rail, 40 by 36. For `asChild` in a trigger or around a link. */
export const sidebarRailItemClass = cn(
  'relative flex h-4.5 w-5 shrink-0 items-center justify-center rounded-md transition-colors',
  'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-expanded:bg-muted',
  '[&_svg]:size-2.25 [&_svg]:shrink-0 [&_svg]:text-muted-foreground',
  'data-[here=true]:bg-primary-soft data-[here=true]:[&_svg]:text-primary',
);

/** Something to look at behind an icon. The number is said by the icon's name and tooltip. */
export function UnreadDot({
  tone = 'warning',
  className,
}: {
  tone?: 'success' | 'warning' | 'danger' | 'neutral';
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'absolute right-0.5 top-0.5 size-1 rounded-full ring-2 ring-surface',
        {
          success: 'bg-success',
          warning: 'bg-warning',
          danger: 'bg-danger',
          neutral: 'bg-muted-foreground',
        }[tone],
        className,
      )}
    />
  );
}
