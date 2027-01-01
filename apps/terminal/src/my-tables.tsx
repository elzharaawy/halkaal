import { cn, floorStateLook } from '@tably/ui';
import type { FloorMark } from './kitchen-feed';
import { formatMoney } from './selection';
import { FLOOR_STATE_LABELS, type FloorState } from './table-label';

export interface OpenEntry {
  id: string;
  /** "Table 4", "Takeaway #35". */
  title: string;
  detail: string;
  totalMinor: number;
  /** Null: nothing to say about it. */
  state: FloorState | null;
  mark: FloorMark | undefined;
}
export interface OpenGroup {
  title: string;
  entries: OpenEntry[];
}

/** "2 ready to serve · the kitchen has a question". */
const markText = (m: FloorMark) =>
  [
    m.ready > 0 ? `${m.ready} ready to serve` : null,
    m.asks > 0 ? 'The kitchen has a question' : null,
  ]
    .filter(Boolean)
    .join(' · ');

/** The bills of whoever is signed in, and every order without a table: how many, how much, and each one by its kind. */
export function MyTables({
  groups,
  onOpen,
}: {
  groups: OpenGroup[];
  onOpen: (id: string) => void;
}) {
  const entries = groups.flatMap((g) => g.entries);
  const total = entries.reduce((sum, e) => sum + e.totalMinor, 0);
  return (
    <>
      <div className="grid gap-1">
        <div className="flex items-center justify-between gap-1">
          <h2 className="text-[24px] leading-4 font-semibold">My tables</h2>
          <span className="flex h-4.5 items-center rounded-md bg-muted px-1 text-body font-medium text-muted-foreground tabular-nums">
            {entries.length} open
          </span>
        </div>
        <p className="flex h-4.25 items-center justify-between rounded-md bg-primary-soft px-1.5 text-primary">
          <span className="text-body">Open total</span>
          <span className="text-title-sm font-semibold tabular-nums">{formatMoney(total)}</span>
        </p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto max-lg:flex-none max-lg:overflow-visible">
        {entries.length === 0 ? (
          <p className="text-body text-muted-foreground">Nothing open yet.</p>
        ) : null}
        {groups
          .filter((g) => g.entries.length > 0)
          .map((g) => (
            <section key={g.title} aria-label={g.title}>
              <h3 className="border-b pt-0.5 pb-0.5 text-body font-medium text-muted-foreground">
                {g.title}
              </h3>
              <ul>
                {g.entries.map((e) => (
                  <li key={e.id} className="border-b">
                    <button
                      type="button"
                      onClick={() => onOpen(e.id)}
                      className="block min-h-6 w-full rounded-sm py-0.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                    >
                      <span className="flex justify-between gap-1 text-body leading-2.5 font-medium">
                        <span className="truncate">{e.title}</span>
                        <span className="tabular-nums">{formatMoney(e.totalMinor)}</span>
                      </span>
                      <span className="flex justify-between gap-1 text-caption text-muted-foreground">
                        <span className="truncate tabular-nums">{e.detail}</span>
                        {e.state ? (
                          <span
                            className={cn(
                              'flex shrink-0 items-center gap-0.5',
                              floorStateLook[e.state].text,
                            )}
                          >
                            <span
                              aria-hidden
                              className={cn('size-0.75 rounded-full', floorStateLook[e.state].dot)}
                            />
                            {FLOOR_STATE_LABELS[e.state]}
                          </span>
                        ) : null}
                      </span>
                      {e.mark ? (
                        <span
                          className={cn(
                            'block text-body-sm font-medium',
                            e.mark.asks > 0 ? 'text-danger' : 'text-success',
                          )}
                        >
                          {markText(e.mark)}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
      </div>
    </>
  );
}
