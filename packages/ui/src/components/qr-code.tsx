import { encode } from 'uqr';
import { cn } from '../lib/cn';

/** A QR code in the design's own colours, always dark on light (many phones cannot read one the other way round). */
export function QrCode({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const { size, data } = encode(text, { border: 2 });
  // One path, not a square each: a page may hold a code for every table.
  const d = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className={cn(
        'size-30 rounded-md bg-surface text-foreground dark:bg-foreground dark:text-background',
        className,
      )}
      shapeRendering="crispEdges"
    >
      <path d={d} fill="currentColor" />
    </svg>
  );
}
