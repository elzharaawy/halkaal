import { relayLogsSchema, type RelayLogEntry } from '@tably/domain';
import {
  Button,
  Input,
  SegmentedControl,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { dateTime } from './format';
import { usePoll } from './poll';

type Show = 'all' | 'problems';
const LEVEL = {
  info: { tone: 'neutral', label: 'Info' },
  warning: { tone: 'warning', label: 'Warning' },
  error: { tone: 'danger', label: 'Error' },
} as const;

const asText = (e: RelayLogEntry) =>
  `${e.at}  ${LEVEL[e.level].label.padEnd(7)}  ${e.message}${e.detail ? `  (${e.detail})` : ''}`;

/** Relay console › Logs: what the Relay did lately, without anything secret, to read or to copy for Tably support. */
export function Logs() {
  const { data } = usePoll('/relay/logs', relayLogsSchema, 3000);
  const [show, setShow] = useState<Show>('all');
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState<boolean | null>(null);
  const entries = data?.entries ?? [];
  const problems = entries.filter((e) => e.level !== 'info').length;
  const q = query.trim().toLowerCase();
  const shown = entries.filter(
    (e) =>
      (show === 'all' || e.level !== 'info') &&
      (!q || `${e.message} ${e.detail ?? ''}`.toLowerCase().includes(q)),
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown.map(asText).join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
    setTimeout(() => setCopied(null), 3000);
  };
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="flex-1">
          <h1 className="text-display font-semibold">Logs</h1>
          <p className="text-body-lg text-muted-foreground">
            What this Relay did lately. PINs, codes, keys and guests’ details are never shown here.
          </p>
        </div>
        <Button variant="outline" disabled={shown.length === 0} onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Copied' : copied === false ? 'Could not copy' : 'Copy for support'}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          type="search"
          aria-label="Search the log"
          placeholder="Search the log"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-32"
        />
        <SegmentedControl<Show>
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: `All (${entries.length})` },
            { value: 'problems', label: `Warnings and errors (${problems})` },
          ]}
        />
      </div>
      <Table aria-label="Log">
        <TableHeader>
          <TableRow>
            <TableHead>Time</TableHead>
            <TableHead>Level</TableHead>
            <TableHead>What happened</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data && shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={3} className="text-center text-muted-foreground">
                {entries.length === 0 ? 'Nothing logged yet.' : 'Nothing matches.'}
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((e) => (
            <TableRow key={e.id}>
              <TableCell className="whitespace-nowrap align-top tabular-nums">
                {dateTime(e.at, true)}
              </TableCell>
              <TableCell className="align-top">
                <StatusPill tone={LEVEL[e.level].tone}>{LEVEL[e.level].label}</StatusPill>
              </TableCell>
              <TableCell className="w-full whitespace-normal break-words">
                {e.message}
                {e.detail ? (
                  <span className="block text-body text-muted-foreground">{e.detail}</span>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
