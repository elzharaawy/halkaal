import type { RelayLocationStatus } from '@tably/domain';
import { Button, Tooltip } from '@tably/ui';
import { Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import type { NavModule } from '../lib/nav';
import { searchable } from '../lib/search';
import { AccountMenu } from './account-menu';
import { FullScreenButton } from './full-screen';
import { HqSearch } from './hq-search';
import { NotificationBell } from './notifications';
import { SyncPill } from './relay-status';
import { TradingDay } from './trading-day';

/**
 * The top bar (design `14 update design/top-bar-dashboard-tools`). It goes by its own width, not the window's, as the
 * sidebar beside it may be wide or narrow: with less room the search becomes an icon, then the sync pill, then the day
 * goes. Those steps are the `@max-[...]/bar` classes below.
 */
export function TopBar({
  page,
  shell,
  menu,
  sidebar,
  modules,
  mac,
  relays,
  person,
  day,
  bell,
  customizer,
}: {
  page: { section: string; title: string } | undefined;
  /** Its own colours (`shellOf`); none = the page's. */
  shell: string | undefined;
  /** The menu panel and its button, below 1024px. */
  menu: ReactNode;
  sidebar: { collapsed: boolean; toggle: () => void };
  modules: NavModule[];
  mac: boolean;
  relays: readonly RelayLocationStatus[];
  person: { name: string; role: string; permissions: readonly string[]; everywhere: boolean };
  /** The trading day where HQ is; null = no location yet. */
  day: { today: string; place: string } | null;
  /** Null = this person's role hears of nothing. */
  bell: { unread: number; places: number } | null;
  customizer: ReactNode;
}) {
  const may = (permission: string) => person.permissions.includes(permission);
  const toggle = sidebar.collapsed ? 'Expand the sidebar' : 'Collapse the sidebar';
  return (
    <header
      data-shell={shell}
      className="@container/bar h-8 shrink-0 border-b bg-surface text-foreground print:hidden"
    >
      <div className="flex h-full items-center gap-1 px-3 @max-[640px]/bar:gap-0.5 @max-[640px]/bar:px-1.5">
        {menu}
        <Tooltip label={toggle}>
          <Button
            variant="outline"
            size="icon"
            aria-label={toggle}
            aria-expanded={!sidebar.collapsed}
            onClick={sidebar.toggle}
            className="max-lg:hidden"
          >
            <Menu aria-hidden />
          </Button>
        </Tooltip>
        <div className="ml-0.5 min-w-0 flex-1 leading-tight">
          {page ? (
            <>
              <div className="truncate text-caption text-muted-foreground">{page.section}</div>
              <h1 className="truncate text-title-sm font-semibold">{page.title}</h1>
            </>
          ) : null}
        </div>
        <HqSearch
          modules={modules}
          may={searchable(person.permissions, person.everywhere)}
          mac={mac}
          boxClassName="@max-[1100px]/bar:hidden"
          iconClassName="@min-[1100px]/bar:hidden"
        />
        {day ? (
          <TradingDay
            day={day.today}
            place={day.place}
            canOpen={may('reports:read')}
            className="@max-[640px]/bar:hidden"
          />
        ) : null}
        <SyncPill
          relays={relays}
          linkTo={may('devices:manage') ? '/devices/sync' : null}
          labelClassName="@max-[900px]/bar:sr-only"
          className="shrink-0 max-w-32 @max-[900px]/bar:size-4.5 @max-[900px]/bar:px-0"
        />
        <FullScreenButton />
        {bell ? <NotificationBell {...bell} /> : null}
        {customizer}
        <AccountMenu name={person.name} role={person.role} />
      </div>
    </header>
  );
}
