import type { Dashboard } from '@tably/domain';
import { cn } from '@tably/ui';
import { axisStep, comparedWith, hourPoints, hourText } from '../lib/dashboard';
import { formatMoney } from '../lib/money';

/** `$1,500`: whole dollars on the axis. */
const axisMoney = (cents: number) => formatMoney(cents).replace(/\.00$/, '');

/**
 * Sales by hour (design `Dashboard.png`): bars for the days shown, a dashed line for the days compared with. On an
 * unfinished day the line stops being a comparison now; what followed that day goes on in a lighter line. HTML bars and
 * text, so they keep their size on a phone.
 */
export function SalesByHour({ dashboard: d }: { dashboard: Dashboard }) {
  const points = hourPoints(d);
  const n = points.length;
  const highest = Math.max(100, ...points.flatMap((p) => [p.now, p.before, p.later ?? 0]));
  const step = axisStep(highest);
  const lines = Math.ceil(highest / step);
  const top = step * lines;
  const up = (v: number) => (Math.max(0, v) * 100) / top;
  const cut = points.findIndex((p) => p.later !== null);
  const compared = cut === -1 ? points : points.slice(0, cut);
  const at = (v: number, i: number) => `${i + 0.5},${100 - up(v)}`;
  const line = compared.map((p, i) => at(p.before, i)).join(' ');
  const later =
    cut > 0
      ? [
          at(points[cut - 1]!.before, cut - 1),
          ...points.slice(cut).map((p, i) => at(p.later ?? 0, cut + i)),
        ].join(' ')
      : null;
  const anyBefore = points.some((p) => p.before > 0 || (p.later ?? 0) > 0);
  const busiest = points.reduce((t, p) => (p.now > t.now ? p : t), points[0]!);
  const name = comparedWith(d, d.sales!.previous);
  // Every time zone in use is a whole number of hours (or its minutes match) from UTC.
  const nowText =
    d.nowHour === null
      ? null
      : `Now ${hourText(d.nowHour)}:${hourText(new Date(d.now).getUTCMinutes())}`;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-body-sm text-muted-foreground">
        <span className="flex items-center gap-1">
          <i className="size-1.5 rounded-sm bg-primary" aria-hidden />
          {d.range === 'today' ? 'Today' : 'These days'}
        </span>
        {anyBefore ? (
          <span className="flex items-center gap-1">
            <i className="w-2 border-t-2 border-dashed border-muted-foreground" aria-hidden />
            {name.charAt(0).toUpperCase() + name.slice(1)}
            {later ? ' (lighter: later that day)' : ''}
          </span>
        ) : null}
      </div>
      <div
        role="img"
        aria-label={`Net sales by hour. ${
          busiest.now > 0
            ? `Busiest from ${hourText(busiest.hour)}:00: ${formatMoney(busiest.now)}.`
            : 'No sales.'
        }`}
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2"
      >
        <div className="relative h-28 min-w-5 text-right text-caption text-muted-foreground max-sm:h-22">
          {/* Keeps the column as wide as its longest amount. */}
          <span className="invisible">{axisMoney(top)}</span>
          {Array.from({ length: lines + 1 }, (_, i) => (
            <span
              key={i}
              className="absolute right-0 -translate-y-1/2 tabular-nums"
              style={{ top: `${100 - (i * 100) / lines}%` }}
            >
              {i === 0 ? '0' : axisMoney(i * step)}
            </span>
          ))}
        </div>
        <div className="relative h-28 max-sm:h-22">
          {Array.from({ length: lines + 1 }, (_, i) => (
            <div
              key={i}
              className="absolute inset-x-0 border-t"
              style={{ top: `${(i * 100) / lines}%` }}
            />
          ))}
          <div className="absolute inset-0 flex">
            {points.map((p) => (
              <div
                key={p.hour}
                className="relative flex h-full flex-1 items-end justify-center"
                title={`${hourText(p.hour)}:00 · ${formatMoney(p.now)}, ${name}: ${formatMoney(
                  p.later ?? p.before,
                )}`}
              >
                <div
                  className="w-3/5 rounded-t-sm bg-primary"
                  style={{ height: `${up(p.now)}%`, minHeight: p.now > 0 ? 2 : 0 }}
                />
                {nowText && p.hour === d.nowHour ? (
                  <span
                    className="absolute left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-sm bg-foreground px-0.75 py-0.25 text-caption font-medium text-background"
                    style={{ bottom: `min(calc(${up(Math.max(p.now, p.before))}% + 8px), 90%)` }}
                  >
                    {nowText}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
          {anyBefore ? (
            <svg
              viewBox={`0 0 ${n} 100`}
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 size-full overflow-visible fill-none stroke-muted-foreground"
              aria-hidden
            >
              {[line, later].map((l, i) =>
                l ? (
                  <polyline
                    key={i}
                    points={l}
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    vectorEffect="non-scaling-stroke"
                    className={cn(i === 1 && 'opacity-40')}
                  />
                ) : null,
              )}
            </svg>
          ) : null}
        </div>
        <span />
        <div className="flex pt-0.5 text-center text-caption text-muted-foreground">
          {points.map((p, i) => (
            <span
              key={p.hour}
              className={cn('flex-1', i % 2 && 'invisible', i % 4 && 'max-sm:invisible')}
            >
              {hourText(p.hour)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The line at the foot of a tile: the last two weeks' whole days. Nothing until two of them have sales. */
export function TrendLine({ values, label }: { values: readonly number[]; label: string }) {
  if (values.filter((v) => v > 0).length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values, 0);
  const y = (v: number) => 2 + ((max - v) * 28) / (max - min || 1);
  return (
    <svg
      viewBox={`0 0 ${values.length - 1} 32`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className="mt-auto h-4 w-full fill-none stroke-primary pt-0.5"
    >
      <title>{label}</title>
      <polyline
        points={values.map((v, i) => `${i},${y(v)}`).join(' ')}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
