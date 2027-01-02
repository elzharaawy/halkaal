import type { RelayLogEntry } from '@tably/domain';
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';

/*
 * The log as the console's Logs page shows it: the last entries, kept in memory, filled again after a restart from the end
 * of the service's log file. It must be safe on a screen anyone may walk past, so it is made of what is known to be
 * harmless: the message, and a short list of plain fields. Everything else in a log line (headers, bodies, addresses with
 * a query, database parameters, the pairing code) stays out, and what is shown still goes through `redact`.
 */

const KEEP = 1_000;
const TAIL_BYTES = 512 * 1024;
const MAX_TEXT = 400;

/** Fields worth showing, as people read them. Nothing outside this list is ever shown. */
const FIELDS: Record<string, string> = {
  version: 'version',
  from: 'from',
  to: 'to',
  previous: 'previous',
  location: 'location',
  printer: 'printer',
  kind: 'kind',
  photos: 'photos',
  recovered: 'orders',
  sent: 'changes sent',
  orders: 'orders',
  timeEntries: 'clock entries',
  printers: 'printers',
  name: 'name',
  notAfter: 'valid until',
};

const HIDDEN = '[hidden]';
const RULES: [RegExp, string][] = [
  // A failed query's text can quote what people typed, and its parameters are the values themselves.
  [/(Failed query:|\bparams:)[\s\S]*$/i, `$1 ${HIDDEN}`],
  [/-----BEGIN[\s\S]*?(-----END[^-]*-----|$)/g, HIDDEN],
  [/\$argon2\S+/g, HIDDEN],
  // user:password@ and everything after the ? of an address.
  [/(\w+:\/\/)[^/\s@]+@/g, `$1${HIDDEN}@`],
  [/\?[^\s"'<>)]*/g, ''],
  [/\bBearer\s+\S+/gi, `Bearer ${HIDDEN}`],
  [/\bthe code [A-Z0-9]{6}\b/g, `the code ${HIDDEN}`],
  [
    /\b(pin|passcode|password|passwd|secret|token|credential|api[_-]?key|authorization|cookie|signature)(["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
    `$1$2${HIDDEN}`,
  ],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, HIDDEN],
  // Tokens, keys and hashes: long runs of base64 or hex (ids, 36 characters with dashes, are left alone).
  [/(?<![\w/+-])(?![0-9a-f]{8}-[0-9a-f]{4}-)[A-Za-z0-9_+/=-]{40,}/g, HIDDEN],
  [/\b[0-9a-f]{32,}\b/gi, HIDDEN],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, HIDDEN],
];

/** `text` without anything that could be a secret, a PIN or a person's address. */
export function redact(text: string): string {
  const clean = RULES.reduce((t, [find, put]) => t.replace(find, put), text)
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT)}…` : clean;
}

type Entry = Omit<RelayLogEntry, 'id'>;
const levelOf = (n: unknown): Entry['level'] =>
  typeof n !== 'number' || n < 40 ? 'info' : n < 50 ? 'warning' : 'error';

/** One line of the log as the page shows it; null when it is not for the page. `at`: for a line without its own time. */
export function readLine(line: string, at: string): Entry | null {
  // The Windows service writes plain lines about starting, stopping and updates.
  if (!line.startsWith('{')) {
    const service = /^(service: |Tably Relay cannot start: )/.test(line);
    return service ? { at, level: 'info', message: redact(line), detail: null } : null;
  }
  let row: Record<string, unknown>;
  try {
    row = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { msg, err, req, res } = row as {
    msg?: unknown;
    err?: string | { message?: unknown };
    req?: { method?: unknown; url?: unknown };
    res?: { statusCode?: unknown };
  };
  // Every request a tablet or this console makes: only the ones that broke are news.
  const status = typeof res?.statusCode === 'number' ? res.statusCode : null;
  if (msg === 'incoming request' || (status !== null && status < 500)) return null;
  const reason =
    typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : '';
  const message = redact(typeof msg === 'string' ? msg : '') || redact(reason);
  if (!message) return null;
  const facts = Object.entries(FIELDS).flatMap(([key, label]) => {
    const v = row[key];
    return (typeof v === 'string' && v) || typeof v === 'number' ? [`${label} ${v}`] : [];
  });
  if (typeof req?.method === 'string' && typeof req.url === 'string')
    facts.unshift(`${req.method} ${req.url.split('?')[0]}`);
  const detail = redact([reason, ...facts].filter(Boolean).join(' · '));
  return {
    at: typeof row.time === 'number' ? new Date(row.time).toISOString() : at,
    level: levelOf(row.level),
    message,
    detail: detail && detail !== message ? detail : null,
  };
}

export class LogBook {
  private entries: RelayLogEntry[] = [];
  private nextId = 1;

  /** `file`: the service's log, read once so the page also tells what happened before this start. */
  constructor(file: string | null = null) {
    if (file) for (const line of tail(file)) this.add(line);
  }

  add(line: string): void {
    const entry = readLine(line, this.entries.at(-1)?.at ?? new Date().toISOString());
    if (!entry) return;
    this.entries.push({ id: this.nextId++, ...entry });
    if (this.entries.length > KEEP) this.entries.splice(0, this.entries.length - KEEP);
  }

  /** Newest first. */
  latest(limit: number): RelayLogEntry[] {
    return this.entries.slice(-limit).reverse();
  }
}

/** The last lines of a file, oldest first; none when it cannot be read (the page is no reason not to start). */
function tail(file: string): string[] {
  if (!existsSync(file)) return [];
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split(/\r?\n/);
    // Cut off somewhere in a line: leave that one out.
    return start > 0 ? lines.slice(1) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
