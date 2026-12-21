import { hourLabel } from '../lib/sales-report';

/**
 * Bars per hour of the day, the highest one filled (designs `sales-summary` "By hour", `kitchen-times` "Average by
 * hour"). Hours without data between the first and the last are shown empty.
 */
export function HourBars({
  values,
  label,
  format,
}: {
  values: readonly { hour: number; value: number }[];
  label: string;
  format: (v: number) => string;
}) {
  const of = new Map(values.map((v) => [v.hour, v.value]));
  const hours = values.map((v) => v.hour);
  const lo = Math.min(11, ...hours);
  const hi = Math.max(22, ...hours);
  const all = Array.from({ length: hi - lo + 1 }, (_, i) => ({
    hour: lo + i,
    value: of.get(lo + i) ?? 0,
  }));
  const max = Math.max(1, ...all.map((h) => h.value));
  const top = all.reduce((t, h) => (h.value > t.value ? h : t), all[0]!);
  const w = 330;
  const h = 150;
  const slot = w / all.length;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-auto w-full" role="img" aria-label={label}>
      {all.map((b, i) => {
        const bh = Math.max(b.value > 0 ? 2 : 0, ((h - 24) * Math.max(0, b.value)) / max);
        return (
          <g key={b.hour}>
            <rect
              x={i * slot + 3}
              y={h - 20 - bh}
              width={slot - 6}
              height={bh}
              rx={3}
              className={b === top && b.value > 0 ? 'fill-primary' : 'fill-primary-soft'}
            >
              <title>{`${hourLabel(b.hour)}: ${format(b.value)}`}</title>
            </rect>
            {i % 2 === 0 ? (
              <text
                x={i * slot + slot / 2}
                y={h - 4}
                textAnchor="middle"
                className="fill-muted-foreground text-caption"
              >
                {hourLabel(b.hour)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
