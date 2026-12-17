import { Slot } from 'radix-ui';
import * as React from 'react';
import { cn } from '../lib/cn';

/** App navigation rail for HQ. Compose with SidebarHeader, SidebarNav, SidebarItem, SidebarFooter. */
export function Sidebar({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <aside
      className={cn(
        'flex h-full w-30 shrink-0 flex-col border-r bg-surface text-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex h-8 items-center gap-1 border-b px-2', className)} {...props} />;
}

export function SidebarNav({
  className,
  label = 'Main',
  ...props
}: React.HTMLAttributes<HTMLElement> & { label?: string }) {
  return (
    <nav
      aria-label={label}
      className={cn('flex flex-1 flex-col gap-0.5 overflow-y-auto p-1', className)}
      {...props}
    />
  );
}

export function SidebarSection({
  title,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { title: string }) {
  return (
    <div className={cn('flex flex-col gap-0.5 pt-1', className)} {...props}>
      <div className="px-1 pb-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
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
          'flex h-5 items-center gap-1 rounded-md px-1 text-sm font-medium text-muted-foreground transition-colors',
          'hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'aria-[current=page]:bg-primary-subtle aria-[current=page]:text-primary dark:aria-[current=page]:text-ring',
          '[&_svg]:size-2 [&_svg]:shrink-0',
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

export function SidebarFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('border-t p-1', className)} {...props} />;
}
