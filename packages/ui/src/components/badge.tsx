import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '../lib/cn';

export const badgeVariants = cva(
  'inline-flex items-center gap-0.5 whitespace-nowrap rounded-sm px-1 py-0.25 text-xs font-medium',
  {
    variants: {
      tone: {
        neutral: 'bg-muted text-muted-foreground',
        primary: 'bg-primary-subtle text-primary dark:text-ring',
        success: 'bg-success/15 text-success',
        warning: 'bg-warning/15 text-warning',
        danger: 'bg-danger/15 text-danger',
        info: 'bg-info/15 text-info',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

const dotTone: Record<BadgeTone, string> = {
  neutral: 'bg-muted-foreground',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};

export interface StatusPillProps extends Omit<BadgeProps, 'tone'> {
  tone?: BadgeTone;
  /** Animate the dot, e.g. for "in progress" states. */
  pulse?: boolean;
}

/** Rounded status label with a coloured dot, e.g. order and ticket states. */
export function StatusPill({
  className,
  tone = 'neutral',
  pulse = false,
  children,
  ...props
}: StatusPillProps) {
  return (
    <span className={cn(badgeVariants({ tone }), 'rounded-full px-1.5', className)} {...props}>
      <span
        aria-hidden
        className={cn('size-1 rounded-full', dotTone[tone], pulse && 'animate-pulse')}
      />
      {children}
    </span>
  );
}
