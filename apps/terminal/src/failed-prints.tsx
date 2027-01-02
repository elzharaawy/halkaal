import type { FailedPrint } from '@tably/domain';
import { Button, Card } from '@tably/ui';
import { ArrowLeft, Printer } from 'lucide-react';
import { useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { clock } from './floor';
import { useKitchen } from './kitchen-feed';
import { ONLINE_POLL_MS } from './online-feed';
import { ShellContext, TopBar } from './shell';

export const printsText = (n: number): string =>
  n === 0
    ? 'That was printed on another till already'
    : `Printing ${n === 1 ? 'it' : `${n} prints`} again`;

/** Kitchen tickets and receipts of today that no printer brought out (Relay locations only). */
export function FailedPrintsScreen({
  locationId,
  onBack,
}: {
  locationId: string;
  onBack: () => void;
}) {
  const { relayDown } = useContext(ShellContext);
  const { feed } = useKitchen();
  const [prints, setPrints] = useState<readonly FailedPrint[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPrints((await api.failedPrints(locationId)).prints);
      setError(null);
    } catch (e) {
      // Cut off, the line below says so.
      if (e instanceof ApiError && e.code !== 'NETWORK') setError(e.message);
    }
  }, [locationId]);
  useEffect(() => {
    if (relayDown || busy) return;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), ONLINE_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load, relayDown, busy]);

  const retry = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const answer = await api.retryPrints(locationId, ids);
      setPrints(answer.prints);
      setInfo(printsText(answer.retried));
      void feed.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };
  const off = busy || relayDown;

  return (
    <>
      <TopBar>
        <span className="text-title-sm font-semibold">Failed prints</span>
      </TopBar>
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
        <div className="flex items-center justify-between gap-1">
          <Button variant="outline" size="lg" onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
          {prints && prints.length > 1 ? (
            <Button size="lg" disabled={off} onClick={() => void retry(prints.map((p) => p.id))}>
              <Printer aria-hidden /> Retry all ({prints.length})
            </Button>
          ) : null}
        </div>
        {relayDown ? (
          <p role="note" className="rounded-md bg-warning-soft px-1.5 py-1 text-body-lg">
            Printing needs the Relay. Try again when it is back.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
            {error}
          </p>
        ) : null}
        {info ? (
          <p role="status" className="rounded-md bg-success-soft px-1.5 py-1 text-body-lg">
            {info}
          </p>
        ) : null}
        {prints === null && !error ? (
          <p className="text-body-lg text-muted-foreground">Loading…</p>
        ) : null}
        {prints?.length === 0 ? (
          <p className="text-body-lg text-muted-foreground">
            Everything came out. Prints the printer does not bring out show up here.
          </p>
        ) : null}
        <ul aria-label="Failed prints" className="grid gap-1.5">
          {prints?.map((p) => (
            <li key={p.id}>
              <Card className="flex flex-wrap items-center gap-2 p-2">
                <div className="min-w-0 flex-1 leading-tight">
                  <h2 className="text-title-sm font-semibold">
                    {p.kind === 'kitchen' ? `Kitchen ticket ${p.title}` : p.title}
                  </h2>
                  <p className="text-body-lg text-muted-foreground">
                    {[p.printerName, p.tableName ? `Table ${p.tableName}` : null, clock(p.at)]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {p.error ? <p className="text-body-lg text-danger">{p.error}</p> : null}
                </div>
                <Button
                  size="lg"
                  variant="outline"
                  disabled={off}
                  onClick={() => void retry([p.id])}
                  aria-label={`Retry ${p.title}`}
                >
                  <Printer aria-hidden /> Retry
                </Button>
              </Card>
            </li>
          ))}
        </ul>
        {prints && prints.length > 0 ? (
          <p className="text-body text-muted-foreground">
            A kitchen ticket says PRINTED LATE when it comes out now, and is in the reprint report
            with your name. A receipt comes out as it was.
          </p>
        ) : null}
      </main>
    </>
  );
}
