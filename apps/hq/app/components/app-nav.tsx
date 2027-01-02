import type { HqPageKey, NavCounts } from '@tably/domain';
import {
  cn,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SidebarCount,
  SidebarGroup,
  SidebarItem,
  SidebarNav,
  sidebarRailItemClass,
  Tooltip,
  UnreadDot,
} from '@tably/ui';
import { Lock, Search, Star } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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

/** The last poll's counts, for a page that follows them; null before the first one. The layout does the polling. */
export const usePolledCounts = (): NavCounts | null =>
  useFetcher<{ counts: NavCounts | null }>({ key: 'nav-counts' }).data?.counts ?? null;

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

const sum = (item: NavItem | NavModule) => {
  const n = total(item);
  return n > 0 ? <SidebarCount count={n} unit="to look at" /> : null;
};

const starredPages = (modules: NavModule[], favourites: readonly HqPageKey[]) => {
  const all = modules.flatMap(pagesOf);
  return favourites.flatMap((k) => all.find((p) => p.key === k) ?? []);
};

/** A module's pages and groups; one group is open at a time. */
function ModuleItems({
  module,
  active,
  starred,
  group,
  onGroup,
}: {
  module: NavModule;
  active: HqPageKey | null;
  starred: ReadonlySet<string>;
  group: string | null;
  onGroup: (label: string | null) => void;
}) {
  const row = (page: NavPage) => (
    <PageRow
      key={page.key}
      page={page}
      active={page.key === active}
      starred={starred.has(page.key)}
    />
  );
  return module.items.map((item) =>
    'pages' in item ? (
      <SidebarGroup
        key={item.label}
        label={item.label}
        open={group === item.label}
        active={pagesOf(item).some((p) => p.key === active)}
        badge={sum(item)}
        onToggle={() => onGroup(group === item.label ? null : item.label)}
      >
        {item.pages.map(row)}
      </SidebarGroup>
    ) : (
      row(item)
    ),
  );
}

/** Which module and group someone opened (or closed) by hand; forgotten when they go to another page. */
interface Opened {
  at: string;
  module: string | null;
  group: string | null;
}

/**
 * The navigation of HQ: favourites, then the modules. One module and one group in it are open at a time; by default those
 * of the current page. `search` adds "Find a page" on top (the menu panel's; a wide window has the top bar's search).
 */
export function AppNav({
  modules,
  favourites,
  search = false,
}: {
  modules: NavModule[];
  favourites: readonly HqPageKey[];
  search?: boolean;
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
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [pathname]);

  const starred = new Set<string>(favourites);
  const favouritePages = starredPages(modules, favourites);

  /** Down and up move through the results from the search box and back. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!query) return;
    if (e.key === 'Escape') {
      e.preventDefault();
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

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-finding={query ? true : undefined}
      onKeyDown={onKeyDown}
    >
      {search ? (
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
            autoComplete="off"
            className="pl-4.5"
          />
        </div>
      ) : null}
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
                  <ModuleItems
                    module={m}
                    active={active}
                    starred={starred}
                    group={open.group}
                    onGroup={(group) => setOpened({ ...open, group })}
                  />
                </SidebarGroup>
              );
            })}
          </>
        )}
      </SidebarNav>
    </div>
  );
}

/** What an icon of the narrow sidebar opens: a small panel beside it with the pages. */
function RailPanel({
  label,
  icon,
  here = false,
  count = 0,
  children,
}: {
  label: string;
  icon: ReactNode;
  /** The page shown is one of them. */
  here?: boolean;
  /** Things to look at behind it: a dot, and the number in words. */
  count?: number;
  children: ReactNode;
}) {
  // Closed again by going to a page: `visit` changes with every navigation.
  const { key: visit } = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const words = count > 0 ? `${label}, ${count} to look at` : label;
  return (
    <Popover open={openAt === visit} onOpenChange={(open) => setOpenAt(open ? visit : null)}>
      <Tooltip side="right" label={count > 0 ? `${label} · ${count} to look at` : label}>
        <PopoverTrigger aria-label={words} data-here={here} className={sidebarRailItemClass}>
          {icon}
          {count > 0 ? <UnreadDot /> : null}
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={20}
        aria-label={label}
        className="flex w-32 flex-col p-1"
      >
        <p className="px-1.5 pb-0.5 pt-0.25 font-semibold">{label}</p>
        {children}
      </PopoverContent>
    </Popover>
  );
}

function RailModule({
  module: m,
  active,
  starred,
}: {
  module: NavModule;
  active: HqPageKey | null;
  starred: ReadonlySet<string>;
}) {
  const { pathname } = useLocation();
  const home =
    m.items.find((i) => 'pages' in i && i.pages.some((p) => p.key === active))?.label ?? null;
  const [opened, setOpened] = useState({ at: pathname, group: home });
  const pages = pagesOf(m);
  const count = total(m);
  const here = pages.some((p) => p.key === active);
  // A role with one page in a module goes straight to it.
  const only = pages.length === 1 ? pages[0]! : null;
  if (only) {
    const words = [
      only.label,
      only.count ? `${only.count.n} ${only.count.unit}` : null,
      only.locked ? 'not in your plan' : null,
    ]
      .filter(Boolean)
      .join(', ');
    return (
      <Tooltip side="right" label={words}>
        <Link
          to={only.to}
          aria-label={words}
          aria-current={here ? 'page' : undefined}
          data-here={here}
          className={sidebarRailItemClass}
        >
          <m.icon aria-hidden />
          {count > 0 ? <UnreadDot /> : null}
        </Link>
      </Tooltip>
    );
  }
  return (
    <RailPanel label={m.label} icon={<m.icon aria-hidden />} here={here} count={count}>
      <ModuleItems
        module={m}
        active={active}
        starred={starred}
        group={opened.at === pathname ? opened.group : home}
        onGroup={(group) => setOpened({ at: pathname, group })}
      />
    </RailPanel>
  );
}

/** The same navigation as a bar of icons: starred pages, then the modules. */
export function RailNav({
  modules,
  favourites,
}: {
  modules: NavModule[];
  favourites: readonly HqPageKey[];
}) {
  const active = currentPage(useLocation().pathname);
  const starred = new Set<string>(favourites);
  const favouritePages = starredPages(modules, favourites);
  return (
    <SidebarNav className="w-full items-center gap-1 px-0">
      {favouritePages.length ? (
        <RailPanel label="Favourites" icon={<Star aria-hidden />}>
          {favouritePages.map((p) => (
            <PageRow key={p.key} page={p} active={p.key === active} starred withIcon />
          ))}
        </RailPanel>
      ) : null}
      {modules.map((m) => (
        <RailModule key={m.key} module={m} active={active} starred={starred} />
      ))}
    </SidebarNav>
  );
}
