import type { HqSearch as Found } from '@tably/domain';
import { Button, cn, Modal, ModalContent, ModalTrigger } from '@tably/ui';
import { Lock, Search, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { NavModule } from '../lib/nav';
import { asksApi, searchGroups, searchPrompt, type Searchable } from '../lib/search';

/** Long enough that a word typed at normal speed asks once. */
const PAUSE_MS = 200;

type Answer = { q: string; found: Found | null; failed: boolean };

/** Ask for what was typed. A POST: the text is never part of an address (`routes/search.ts`). */
async function ask(q: string, signal: AbortSignal): Promise<Answer> {
  const res = await fetch('/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q }),
    signal,
  });
  // Sent to the sign-in page: the session ended. The page itself goes there and comes back.
  if (res.redirected) window.location.reload();
  if (!res.ok) return { q, found: null, failed: true };
  return { q, found: ((await res.json()) as { found: Found | null }).found, failed: false };
}

/** The search of the top bar: the box (an icon where it does not fit) and the panel it opens. */
export function HqSearch({
  modules,
  may,
  mac,
  boxClassName,
  iconClassName,
}: {
  modules: NavModule[];
  may: Searchable;
  /** On a Mac the shortcut is ⌘K. */
  mac: boolean;
  /** When the whole box shows, and when only its icon does. */
  boxClassName: string;
  iconClassName: string;
}) {
  const [open, setOpen] = useState(false);
  const prompt = searchPrompt(may);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k')
        return;
      e.preventDefault();
      // Not over another dialog: going to a page would throw away what is typed in it.
      if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger
        aria-keyshortcuts="Control+K Meta+K"
        className={cn(
          'flex h-4.5 w-36 shrink-0 items-center gap-1 rounded-md border bg-background px-1.5 text-body-sm text-muted-foreground hover:border-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          boxClassName,
        )}
      >
        <Search className="size-2 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">{prompt}</span>
        <kbd
          aria-hidden
          className="rounded-sm bg-muted px-0.75 py-0.25 font-sans text-caption font-medium text-foreground"
        >
          {mac ? '⌘K' : 'Ctrl K'}
        </kbd>
      </ModalTrigger>
      <ModalTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label={prompt}
          title={prompt}
          className={iconClassName}
        >
          <Search aria-hidden />
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Search"
        hideTitle
        className="top-1 max-w-80 translate-y-0 gap-0 overflow-hidden p-0 sm:top-10 sm:max-h-[calc(100dvh-160px)] [&>button:last-child]:right-1.25 [&>button:last-child]:top-1.25"
      >
        <SearchPanel modules={modules} may={may} prompt={prompt} onDone={() => setOpen(false)} />
      </ModalContent>
    </Modal>
  );
}

/** What is typed and what it finds. It starts empty each time: a guest's name does not stay on the screen. */
function SearchPanel({
  modules,
  may,
  prompt,
  onDone,
}: {
  modules: NavModule[];
  may: Searchable;
  prompt: string;
  onDone: () => void;
}) {
  const id = useId();
  const here = useLocation();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const q = text.trim();
  const asking = asksApi(q, may);
  useEffect(() => {
    if (!asking) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      ask(q, stop.signal).then(setAnswer, () => {
        if (!stop.signal.aborted) setAnswer({ q, found: null, failed: true });
      });
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [q, asking, attempt]);

  const current = asking && answer?.q === q ? answer : null;
  const waiting = asking && !current;
  const groups = q ? searchGroups({ modules, q, found: current?.found ?? null, here }) : [];
  const hits = groups.flatMap((g) => g.hits);
  const active = hits[Math.min(at, hits.length - 1)];

  const move = (to: number) => {
    const next = (to + hits.length) % hits.length;
    setAt(next);
    list.current
      ?.querySelector(`[id="${id}-${hits[next]!.key}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || hits.length === 0) return;
    const now = active ? hits.indexOf(active) : 0;
    if (e.key === 'ArrowDown') move(now + 1);
    else if (e.key === 'ArrowUp') move(now - 1);
    else if (e.key === 'Enter' && active) {
      onDone();
      void navigate(active.to);
    } else return;
    e.preventDefault();
  };
  const onOpen = (e: MouseEvent) => {
    // A new tab leaves the search as it is.
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey) onDone();
  };

  const status = !q
    ? ''
    : waiting
      ? 'Searching…'
      : hits.length
        ? `${hits.length} result${hits.length === 1 ? '' : 's'}`
        : current?.failed
          ? ''
          : 'Nothing found.';
  return (
    <>
      <div className="flex items-center gap-1 border-b pl-2 pr-8">
        <Search className="size-2.25 shrink-0 text-muted-foreground" aria-hidden />
        <input
          // The dialog moves the focus here, its first field.
          type="text"
          inputMode="search"
          enterKeyHint="go"
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={active ? `${id}-${active.key}` : undefined}
          aria-autocomplete="list"
          aria-label={prompt}
          placeholder={prompt}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={60}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
          className="h-7 min-w-0 flex-1 bg-transparent text-body-lg text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="min-h-0 overflow-y-auto p-1">
        <div
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-label="Results"
          aria-busy={waiting}
          className="grid gap-1"
        >
          {groups.map((g) => (
            <div key={g.label} role="group" aria-label={g.label}>
              <div
                aria-hidden
                className="flex justify-between px-1.5 py-0.5 text-caption font-semibold text-muted-foreground"
              >
                <span>{g.label}</span>
                {g.more ? <span className="font-normal">{g.more}</span> : null}
              </div>
              {g.hits.map((hit) => (
                <Link
                  key={hit.key}
                  id={`${id}-${hit.key}`}
                  role="option"
                  aria-selected={hit === active}
                  tabIndex={-1}
                  to={hit.to}
                  onClick={onOpen}
                  onMouseMove={() => setAt(hits.indexOf(hit))}
                  className="flex items-center gap-1.5 rounded-md px-1.5 py-0.75 aria-selected:bg-primary-soft"
                >
                  <hit.icon className="size-2.25 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{hit.label}</span>
                    <span className="block truncate text-body-sm text-muted-foreground">
                      {hit.detail}
                    </span>
                  </span>
                  {hit.locked ? (
                    <>
                      <Lock className="size-1.75 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="sr-only">Not in your plan</span>
                    </>
                  ) : null}
                </Link>
              ))}
            </div>
          ))}
        </div>
        {current?.failed ? (
          <div
            role="alert"
            className="m-0.5 flex items-center gap-1 rounded-md bg-warning-soft px-1.5 py-1"
          >
            <TriangleAlert className="size-2 shrink-0 text-warning" aria-hidden />
            <span className="flex-1">Only pages are searched: Tably did not answer.</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setAnswer(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </div>
        ) : null}
        <p
          role="status"
          className={cn(
            'px-1.5 py-1 text-muted-foreground',
            hits.length && !waiting ? 'sr-only' : '',
            status ? '' : 'sr-only',
          )}
        >
          {status}
        </p>
        {q ? null : (
          <p className="px-1.5 py-1 text-muted-foreground">
            {[
              'Type the name of a page',
              may.orders && 'an order number',
              may.items && 'an item',
              may.guests && 'a customer’s name or phone',
            ]
              .filter(Boolean)
              .join(', ')}
            .
          </p>
        )}
      </div>
    </>
  );
}
