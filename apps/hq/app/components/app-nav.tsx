import type { HqPageKey, NavCounts } from '@tably/domain';
import { cn, Input, SidebarCount, SidebarGroup, SidebarItem, SidebarNav } from '@tably/ui';
import { Lock, Search, Star } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useFetcher, useLocation, useNavigate } from 'react-router';
import {
  currentPage,
  pagesOf,
  searchPages,
  type NavItem,
  type NavModule,
  type NavPage,
} from '../lib/nav';

/** Keep the sidebar's counts fresh without reloading the page (every 15 s, like the Relay card). */
export function useNavCounts(initial: NavCounts | null): NavCounts | null {
  const fetcher = useFetcher<{ counts: NavCounts | null }>({ key: 'nav-counts' });
  const { load } = fetcher;
  useEffect(() => {
    const t = setInterval(() => void load('/nav-counts'), 15_000);
    return () => clearInterval(t);
  }, [load]);
  // One failed poll keeps what was there.
  return fetcher.data?.counts ?? initial;
}

/** One page: its link, its count or lock, and the star that keeps it under Favourites. */
function PageRow({
  page,
  active = false,
  starred,
  withIcon = false,
  withPlace = false,
}: {
  page: NavPage;
  active?: boolean;
  starred: boolean;
  withIcon?: boolean;
  withPlace?: boolean;
}) {
  const fetcher = useFetcher({ key: `star-${page.key}` });
  // Show the new state while the star is saved.
  const on = fetcher.formData ? fetcher.formData.get('intent') === 'star' : starred;
  const Icon = page.icon;
  return (
    <div className="group/row relative shrink-0">
      <SidebarItem
        asChild
        active={active}
        className={cn(
          withPlace ? 'h-6' : 'h-4 max-lg:h-6',
          withIcon && !withPlace && 'h-4.5',
          page.locked ? 'pr-1.5' : 'pr-4',
        )}
      >
        <Link to={page.to} title={page.locked ? 'Not in your plan' : undefined}>
          {withIcon ? <Icon aria-hidden /> : null}
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className={cn('truncate', page.locked && 'text-muted-foreground')}>
              {page.label}
            </span>
            {withPlace ? (
              <span className="truncate text-caption text-muted-foreground">{page.place}</span>
            ) : null}
          </span>
          {page.count ? (
            <SidebarCount count={page.count.n} unit={page.count.unit} showUnit={page.count.show} />
          ) : null}
          {page.locked ? (
            <>
              <Lock className="!size-2" aria-hidden />
              <span className="sr-only">Not in your plan</span>
            </>
          ) : null}
        </Link>
      </SidebarItem>
      {page.locked ? null : (
        <fetcher.Form method="post" action="/page-favourites" className="contents">
          <input type="hidden" name="key" value={page.key} />
          <input type="hidden" name="intent" value={on ? 'unstar' : 'star'} />
          <button
            type="submit"
            aria-pressed={on}
            aria-label={`Star ${page.label} in the sidebar`}
            className={cn(
              'absolute inset-y-0 right-0 flex w-4 items-center justify-center rounded-md transition-opacity',
              'focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              'group-hover/row:opacity-100 max-lg:opacity-100 [@media(hover:none)]:opacity-100',
              on ? 'opacity-100' : 'opacity-0',
            )}
          >
            <Star
              className={cn(
                'size-1.75',
                on ? 'fill-warning text-warning' : 'text-muted-foreground',
              )}
              aria-hidden
            />
          </button>
        </fetcher.Form>
      )}
    </div>
  );
}

const total = (item: NavItem | NavModule) =>
  pagesOf(item).reduce((sum, p) => sum + (p.count?.n ?? 0), 0);

/** Which module and group someone opened (or closed) by hand; forgotten when they go to another page. */
interface Opened {
  at: string;
  module: string | null;
  group: string | null;
}

/**
 * The navigation of HQ: find a page, favourites, then the modules. One module and one group in it are open at a time;
 * by default those of the current page. `shortcut` lets Ctrl/Cmd + K focus the search (the desktop sidebar's).
 */
export function AppNav({
  modules,
  favourites,
  shortcut = false,
}: {
  modules: NavModule[];
  favourites: readonly HqPageKey[];
  shortcut?: boolean;
}) {
  const { pathname, key: visit } = useLocation();
  const navigate = useNavigate();
  const active = currentPage(pathname);
  const has = (item: NavItem | NavModule) => pagesOf(item).some((p) => p.key === active);
  const homeModule = modules.find(has);
  const homeGroup = homeModule?.items.find((i) => 'pages' in i && has(i));
  const home = {
    at: pathname,
    module: homeModule?.key ?? null,
    group: homeGroup?.label ?? null,
  };
  const [opened, setOpened] = useState<Opened>(home);
  const open = opened.at === pathname ? opened : home;

  const [typed, setTyped] = useState({ at: visit, text: '' });
  const query = typed.at === visit ? typed.text : '';
  const results = searchPages(modules, query);

  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        // Hidden on a narrow window: leave the browser's own shortcut alone.
        if (!input.current?.offsetParent) return;
        e.preventDefault();
        input.current.focus();
        input.current.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcut]);
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [pathname]);

  const starred = new Set<string>(favourites);
  const all = modules.flatMap(pagesOf);
  const favouritePages = favourites.flatMap((k) => all.find((p) => p.key === k) ?? []);

  /** Down and up move through the results from the search box and back. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!query) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // the mobile menu stays open
      setTyped({ at: visit, text: '' });
      input.current?.focus();
      return;
    }
    if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault();
      if (results[0]) void navigate(results[0].to);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const stops = [input.current, ...(list.current?.querySelectorAll<HTMLElement>('a') ?? [])];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    stops[Math.min(stops.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };

  const row = (page: NavPage) => (
    <PageRow
      key={page.key}
      page={page}
      active={page.key === active}
      starred={starred.has(page.key)}
    />
  );
  const sum = (item: NavItem | NavModule) => {
    const n = total(item);
    return n > 0 ? <SidebarCount count={n} unit="to look at" /> : null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="relative px-2 pb-1" role="search">
        <Search
          className="pointer-events-none absolute left-3.5 top-1.5 size-2 text-muted-foreground"
          aria-hidden
        />
        <Input
          ref={input}
          type="search"
          value={query}
          onChange={(e) => setTyped({ at: visit, text: e.target.value })}
          placeholder="Find a page"
          aria-label="Find a page"
          aria-keyshortcuts={shortcut ? 'Control+K Meta+K' : undefined}
          autoComplete="off"
          className="pl-4.5"
        />
        {shortcut && !query ? (
          <kbd
            className="pointer-events-none absolute right-3.5 top-1.5 text-caption text-muted-foreground"
            aria-hidden
          >
            Ctrl K
          </kbd>
        ) : null}
      </div>
      <SidebarNav ref={list} className="gap-0">
        {query.trim() ? (
          <>
            <p
              role="status"
              className={results.length ? 'sr-only' : 'px-1.5 text-muted-foreground'}
            >
              {results.length
                ? `${results.length} page${results.length === 1 ? '' : 's'} found`
                : 'No page matches.'}
            </p>
            {results.map((p) => (
              <PageRow
                key={p.key}
                page={p}
                active={p.key === active}
                starred={starred.has(p.key)}
                withIcon
                withPlace
              />
            ))}
          </>
        ) : (
          <>
            {favouritePages.length ? (
              <div
                role="group"
                aria-label="Starred pages"
                className="mb-0.5 flex shrink-0 flex-col border-b pb-0.5"
              >
                <div className="px-1.5 text-caption font-semibold text-muted-foreground">
                  Favourites
                </div>
                {favouritePages.map((p) => (
                  <PageRow key={p.key} page={p} starred={starred.has(p.key)} withIcon />
                ))}
              </div>
            ) : null}
            {modules.map((m) => {
              const only = pagesOf(m);
              // A role with one page in a module gets the page itself.
              if (only.length === 1)
                return (
                  <PageRow
                    key={m.key}
                    page={only[0]!}
                    active={only[0]!.key === active}
                    starred={starred.has(only[0]!.key)}
                    withIcon
                  />
                );
              const isOpen = open.module === m.key;
              return (
                <SidebarGroup
                  key={m.key}
                  label={m.label}
                  icon={<m.icon aria-hidden />}
                  open={isOpen}
                  active={m.key === home.module}
                  badge={sum(m)}
                  onToggle={() =>
                    setOpened({
                      at: pathname,
                      module: isOpen ? null : m.key,
                      group: m.key === home.module ? home.group : null,
                    })
                  }
                >
                  {m.items.map((item) =>
                    'pages' in item ? (
                      <SidebarGroup
                        key={item.label}
                        label={item.label}
                        open={open.group === item.label}
                        active={has(item)}
                        badge={sum(item)}
                        onToggle={() =>
                          setOpened({
                            ...open,
                            group: open.group === item.label ? null : item.label,
                          })
                        }
                      >
                        {item.pages.map(row)}
                      </SidebarGroup>
                    ) : (
                      row(item)
                    ),
                  )}
                </SidebarGroup>
              );
            })}
          </>
        )}
      </SidebarNav>
    </div>
  );
}
