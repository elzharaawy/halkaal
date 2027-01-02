import { cn } from '@tably/ui';

/** A share of a total as a small bar and "30.6%". Blank when there is no total to share. */
export function ValueShare({ part, whole }: { part: number; whole: number }) {
  if (whole <= 0) return <span className="text-muted-foreground">–</span>;
  const share = (part * 100) / whole;
  return (
    <span className="flex items-center justify-end gap-1">
      <span className="h-1 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span
          className={cn('block h-1 rounded-full bg-primary', share <= 0 && 'hidden')}
          style={{ width: `${Math.min(100, Math.max(1, share))}%` }}
        />
      </span>
      <span className="w-6 text-right tabular-nums">{share.toFixed(1)}%</span>
    </span>
  );
}
