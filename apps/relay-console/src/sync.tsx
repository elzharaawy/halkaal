import { relaySyncLogSchema, type RelayStatus } from '@tably/domain';
import {
  Button,
  Card,
  SegmentedControl,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Cloud, CloudOff, Download, RefreshCw, TriangleAlert, Upload } from 'lucide-react';
import { useState } from 'react';
import { age, dateTime, every, offset, size } from './format';
import { Notices, RetryNow, Tile, useNow } from './overview';
import { usePoll } from './poll';

type Show = 'pending' | 'sent';

/** Relay console › Sync: the link to the cloud, and every change waiting for it or sent in the last 30 days. */
export function Sync({ status }: { status: RelayStatus }) {
  const now = useNow();
  const { sync, hqData } = status;
  const online = sync.cloud !== 'down';
  const [show, setShow] = useState<Show>('pending');
  /** Where each page starts: the last number of the one before. */
  const [starts, setStarts] = useState<number[]>([]);
  const after = starts.at(-1);
  const { data } = usePoll(
    `/relay/sync-log?show=${show}${after ? `&after=${after}` : ''}`,
    relaySyncLogSchema,
    2000,
  );
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h1 className="flex-1 text-display font-semibold">Sync</h1>
        <RetryNow />
      </div>
      <Notices status={status} />

      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <Tile
          icon={online ? <Cloud className="size-2.5" /> : <CloudOff className="size-2.5" />}
          tone={online ? 'success' : 'warning'}
          label="Cloud connection"
          value={online ? 'Online' : 'Offline'}
          detail={
            online
              ? sync.lastSuccessAt
                ? `Last contact ${dateTime(sync.lastSuccessAt)}`
                : 'Connecting…'
              : `${sync.consecutiveFailures} ${sync.consecutiveFailures === 1 ? 'try' : 'tries'} without an answer · retrying ${every(sync.nextAttemptInMs)}`
          }
        />
        <Tile
          icon={<RefreshCw className="size-2.5" />}
          tone="info"
          label="Waiting to go up"
          value={sync.pending}
          detail={
            sync.pending > 0 && sync.oldestPendingAt
              ? `Oldest ${age(sync.oldestPendingAt, now)} · ${size(sync.pendingBytes)}`
              : 'Everything is in the cloud'
          }
        />
        <Tile
          icon={<Upload className="size-2.5" />}
          tone="success"
          label="Last upload"
          value={sync.lastUploadAt ? `${age(sync.lastUploadAt, now)} ago` : 'None yet'}
          detail={
            sync.lastSyncedSeq > 0
              ? `Up to change ${sync.lastSyncedSeq.toLocaleString('en-US')}`
              : 'Since this Relay started'
          }
        />
        <Tile
          icon={<TriangleAlert className="size-2.5" />}
          tone={sync.held > 0 ? 'warning' : 'success'}
          label="Set aside in the cloud"
          value={sync.held}
          detail={sync.held > 0 ? 'Look at them in HQ, Devices › Relay sync' : 'None'}
        />
      </div>

      <Card className="grid gap-1 p-3" role="region" aria-label="Coming down from HQ">
        <h2 className="flex items-center gap-1 text-title-sm font-semibold">
          <Download className="size-2.5 text-muted-foreground" aria-hidden />
          Coming down from HQ
        </h2>
        <p className="text-body-lg">
          {hqData
            ? `Menu (${hqData.items} items), staff (${hqData.staff}) and tables (${hqData.tables}), last changed ${dateTime(hqData.receivedAt)}. This PC keeps a copy, so the venue runs on it without internet.`
            : 'Nothing yet. Menu, staff and tables arrive once the cloud is reached.'}
        </p>
        <p className="text-body text-muted-foreground">
          {sync.clockOffsetMs === null
            ? 'This PC’s clock is checked against Tably’s with the next sync.'
            : Math.abs(sync.clockOffsetMs) < 1000
              ? 'This PC’s clock agrees with Tably’s.'
              : `This PC’s clock is ${offset(sync.clockOffsetMs)} ${sync.clockOffsetMs > 0 ? 'behind' : 'ahead of'} Tably’s.`}
          {!online && sync.lastError ? ` Last answer: ${sync.lastError}.` : ''}
        </p>
      </Card>

      <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="changes">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 id="changes" className="text-title-sm font-semibold">
            Changes
          </h2>
          <SegmentedControl<Show>
            label="Show"
            value={show}
            onChange={(v) => {
              setShow(v);
              setStarts([]);
            }}
            options={[
              { value: 'pending', label: `Waiting (${sync.pending})` },
              { value: 'sent', label: data ? `Sent (${data.sent})` : 'Sent' },
            ]}
          />
        </div>
        <Table aria-labelledby="changes">
          <TableHeader>
            <TableRow>
              <TableHead className="text-right">No.</TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Happened</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground">
                  {show === 'pending' ? 'Nothing is waiting.' : 'Nothing sent in the last 30 days.'}
                </TableCell>
              </TableRow>
            ) : null}
            {data?.rows.map((e) => (
              <TableRow key={e.seq}>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {e.seq}
                </TableCell>
                <TableCell>
                  {e.type}
                  {e.label ? ` ${e.label}` : ''}
                </TableCell>
                <TableCell>{e.source}</TableCell>
                <TableCell className="tabular-nums">{dateTime(e.occurredAt)}</TableCell>
                <TableCell className="text-right tabular-nums">{size(e.sizeBytes)}</TableCell>
                <TableCell>
                  {e.status === 'pending' ? (
                    <StatusPill tone="warning">Pending sync</StatusPill>
                  ) : (
                    <StatusPill tone="success">
                      {e.sentAt ? `Synced ${dateTime(e.sentAt)}` : 'Synced'}
                    </StatusPill>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {starts.length > 0 || data?.more ? (
          <div className="flex justify-end gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={starts.length === 0}
              onClick={() => setStarts((s) => s.slice(0, -1))}
            >
              Back
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!data?.more}
              onClick={() => {
                const last = data?.rows.at(-1)?.seq;
                if (last) setStarts((s) => [...s, last]);
              }}
            >
              Next
            </Button>
          </div>
        ) : null}
      </section>
    </>
  );
}
