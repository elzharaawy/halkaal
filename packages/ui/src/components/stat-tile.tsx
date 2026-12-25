import * as React from 'react';
import { cn } from '../lib/cn';

export interface StatTileProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  label: React.ReactNode;
  value: React.ReactNode;
  /** Small line under the value, e.g. "9 online" or a change against last week. */
  detail?: React.ReactNode;
}

/** Headline number card (design: "Stat tiles"). */
export function StatTile({ label, value, detail, className, children, ...props }: StatTileProps) {
  return (
    <div
      className={cn('flex flex-col gap-0.5 rounded-lg border bg-surface p-2.5', className)}
      {...props}
    >
      <div className="text-body text-muted-foreground">{label}</div>
      <div className="text-display font-semibold tabular-nums">{value}</div>
      {detail ? <div className="text-body-sm text-muted-foreground">{detail}</div> : null}
      {children}
    </div>
  );
}
