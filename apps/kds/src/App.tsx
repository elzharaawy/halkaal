import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatusPill,
  type BadgeTone,
} from '@tably/ui';
import { ChefHat, Clock } from 'lucide-react';
import { useState } from 'react';
import { useOnline } from './use-online';

type TicketStatus = 'new' | 'preparing' | 'ready';

interface Ticket {
  id: string;
  table: string;
  server: string;
  minutes: number;
  status: TicketStatus;
  items: { qty: number; name: string; note?: string }[];
}

// Phase 0 placeholder tickets. Phase 1 streams orders from the Relay.
const INITIAL: Ticket[] = [
  {
    id: 't1',
    table: 'Table 4',
    server: 'Marco',
    minutes: 3,
    status: 'new',
    items: [
      { qty: 2, name: 'Cacio e pepe' },
      { qty: 1, name: 'Burrata', note: 'No basil' },
    ],
  },
  {
    id: 't2',
    table: 'Table 9',
    server: 'Giulia',
    minutes: 8,
    status: 'preparing',
    items: [
      { qty: 1, name: 'Lasagne al forno' },
      { qty: 1, name: 'Tiramisu' },
    ],
  },
  {
    id: 't3',
    table: 'Takeaway #12',
    server: 'Sam',
    minutes: 14,
    status: 'ready',
    items: [{ qty: 3, name: 'Arancini' }],
  },
];

const STATUS: Record<
  TicketStatus,
  { label: string; tone: BadgeTone; next?: TicketStatus; action?: string }
> = {
  new: { label: 'New', tone: 'info', next: 'preparing', action: 'Start' },
  preparing: { label: 'Preparing', tone: 'warning', next: 'ready', action: 'Ready' },
  ready: { label: 'Ready', tone: 'success' },
};

export function App() {
  const online = useOnline();
  const [tickets, setTickets] = useState(INITIAL);
  const advance = (id: string) =>
    setTickets((ts) =>
      ts.map((t) =>
        t.id === id && STATUS[t.status].next ? { ...t, status: STATUS[t.status].next! } : t,
      ),
    );

  return (
    <div className="dark flex min-h-dvh flex-col bg-surface text-foreground">
      <header className="flex h-8 items-center justify-between border-b px-3">
        <div className="flex items-center gap-1 font-semibold">
          <ChefHat className="size-3 text-ring" aria-hidden /> Kitchen · Camden High St
        </div>
        <StatusPill tone={online ? 'success' : 'warning'} pulse={!online}>
          {online ? 'Connected to relay' : 'Offline'}
        </StatusPill>
      </header>
      <main className="grid flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2 p-2">
        {tickets.map((t) => {
          const s = STATUS[t.status];
          return (
            <Card key={t.id} className="flex flex-col bg-background">
              <CardHeader className="flex-row items-center justify-between gap-1 pb-1">
                <CardTitle className="text-xl">{t.table}</CardTitle>
                <StatusPill tone={s.tone} pulse={t.status === 'preparing'}>
                  {s.label}
                </StatusPill>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-2">
                <div className="flex items-center gap-1 text-sm text-muted-foreground">
                  <Clock className="size-2" aria-hidden /> {t.minutes} min · {t.server}
                </div>
                <ul className="flex flex-1 flex-col gap-1 text-lg">
                  {t.items.map((i) => (
                    <li key={i.name}>
                      <span className="font-semibold tabular-nums">{i.qty}×</span> {i.name}
                      {i.note ? (
                        <Badge tone="danger" className="ml-1 align-middle">
                          {i.note}
                        </Badge>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {s.action ? (
                  <Button size="lg" onClick={() => advance(t.id)}>
                    {s.action}
                  </Button>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </main>
    </div>
  );
}
