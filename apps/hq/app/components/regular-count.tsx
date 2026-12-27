import {
  formatQuantity,
  milliToDecimal,
  type Approvers,
  type StockCount,
  type StockItem,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, ArrowLeft, Check, Delete, Eye, Lock } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { ItemSearch } from './item-search';
import { useClockOf } from './location-clock';
import { formatMoney } from '../lib/money';
import { CATEGORY_LABEL, COUNT_UNIT, readQuantity } from '../lib/quantity';
import { FormError, InventoryTabs, PageHeader, usePermissions, type ActionResult } from './bits';

const NO_AREA = 'No area';
const unitLabel = (i: StockItem) => (COUNT_UNIT[i.baseUnit] === 'l' ? 'L' : COUNT_UNIT[i.baseUnit]);
/** A counted quantity as typed on the pad: kilograms, litres or each, without the unit. */
const asTyped = (milli: number, i: StockItem) =>
  milliToDecimal(i.baseUnit === 'each' ? milli : Math.round(milli / 1000));
const signed = (milli: number, i: StockItem) =>
  `${milli > 0 ? '+' : milli < 0 ? '−' : ''}${formatQuantity(Math.abs(milli), i.baseUnit)}`;
const signedMoney = (v: number) =>
  v === 0 ? formatMoney(0) : `${v > 0 ? '+' : '−'}${formatMoney(Math.abs(v))}`;

interface Props {
  businessId: string;
  count: StockCount;
  items: StockItem[];
  locationName: string;
  approvers: Approvers['approvers'];
}

/** A regular count (docs/phase-4-plan.md slice 7): blind entry (design count-blind), then the review (count-review). */
export function RegularCount(props: Props) {
  return props.count.status === 'open' ? <BlindCount {...props} /> : <Review {...props} />;
}

function BlindCount({ businessId, count, items, locationName }: Props) {
  const fetcher = useFetcher<ActionResult>();
  const busy = fetcher.state !== 'idle';
  const canCount = usePermissions().includes('inventory:count');
  /** Found in this place although the sheet did not ask for it. */
  const [added, setAdded] = useState<string[]>([]);
  const scope = new Set([...count.itemIds, ...added]);
  const mine = items.filter((i) => scope.has(i.id));
  const others = items.filter((i) => i.isActive && !scope.has(i.id));
  const lineOf = new Map(count.lines.map((l) => [l.stockItemId, l]));
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      mine.flatMap((i) => {
        const l = lineOf.get(i.id);
        return l ? [[i.id, asTyped(l.countedMilli, i)]] : [];
      }),
    ),
  );
  const areas = [...new Set(mine.map((i) => i.area ?? NO_AREA))].sort((a, b) =>
    a === NO_AREA ? 1 : b === NO_AREA ? -1 : a.localeCompare(b),
  );
  const [area, setArea] = useState(areas[0] ?? NO_AREA);
  const inArea = mine.filter((i) => (i.area ?? NO_AREA) === area);
  const [current, setCurrent] = useState<string | null>(inArea[0]?.id ?? null);
  const [blankAsZero, setBlankAsZero] = useState(false);
  const item = mine.find((i) => i.id === current) ?? null;
  const done = (i: StockItem) => (typed[i.id] ?? '').trim() !== '';
  const counted = mine.filter(done).length;
  const bad = mine.filter(
    (i) =>
      done(i) &&
      !readQuantity(typed[i.id]!, i.baseUnit, COUNT_UNIT[i.baseUnit]) &&
      typed[i.id]!.trim() !== '0',
  );

  const press = (key: string) => {
    if (!item) return;
    setTyped((t) => {
      const cur = t[item.id] ?? '';
      if (key === 'back') return { ...t, [item.id]: cur.slice(0, -1) };
      if (key === '.' && cur.includes('.')) return t;
      if (cur.length >= 9) return t;
      return { ...t, [item.id]: cur + key };
    });
  };
  const next = () => {
    const order = inArea.map((i) => i.id);
    const at = current ? order.indexOf(current) : -1;
    const after = inArea.slice(at + 1).find((i) => !done(i)) ?? inArea[at + 1];
    if (after) setCurrent(after.id);
    else {
      const nextArea = areas[areas.indexOf(area) + 1];
      if (nextArea) {
        setArea(nextArea);
        setCurrent(mine.find((i) => (i.area ?? NO_AREA) === nextArea)?.id ?? null);
      }
    }
  };
  const send = (kind: 'save' | 'submit') =>
    fetcher.submit(
      {
        kind,
        regular: 'true',
        businessId,
        blankAsZero: String(blankAsZero),
        rows: JSON.stringify(
          Object.entries(typed)
            .filter(([, v]) => v.trim() !== '')
            .map(([id, qty]) => ({ id, qty, cost: '' })),
        ),
      },
      { method: 'post' },
    );
  const clock = useClockOf()(count.locationId);
  const started = clock.time(count.startedAt);
  const scopeName =
    count.scopeArea ?? (count.scopeCategory ? CATEGORY_LABEL[count.scopeCategory] : null);

  return (
    <>
      <PageHeader
        description={`Count of ${clock.day(count.startedAt)} at ${locationName}${count.placeName ? `, ${count.placeName}` : ''}${scopeName ? ` · ${scopeName} only` : ''}`}
        actions={
          <Button asChild variant="outline">
            <Link to="/inventory/counts">
              <ArrowLeft aria-hidden /> Counts
            </Link>
          </Button>
        }
      />
      <InventoryTabs />
      <div className="flex items-start gap-1.5 rounded-lg bg-info-soft p-2 text-body">
        <Eye className="mt-0.25 size-2 shrink-0 text-info" aria-hidden />
        <p>
          <strong>Blind count.</strong> What the system expects is hidden until you submit the
          count, so you count what is really on the shelf.
        </p>
      </div>
      <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1.3fr)]">
        <nav aria-label="Storage areas" className="grid content-start gap-1">
          {areas.map((a) => {
            const list = mine.filter((i) => (i.area ?? NO_AREA) === a);
            return (
              <button
                key={a}
                type="button"
                aria-pressed={a === area}
                onClick={() => {
                  setArea(a);
                  setCurrent(list.find((i) => !done(i))?.id ?? list[0]?.id ?? null);
                }}
                className="flex h-7 items-center justify-between rounded-lg border bg-surface px-2 text-title-sm font-medium hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary-soft"
              >
                <span>{a}</span>
                <span className="tabular-nums text-muted-foreground">
                  {list.filter(done).length}/{list.length}
                </span>
              </button>
            );
          })}
          <p className="mt-1 text-body-sm text-muted-foreground">
            {counted} of {mine.length} counted · started {started}
            {count.startedByName ? ` by ${count.startedByName}` : ''}
          </p>
          {canCount && others.length > 0 ? (
            <ItemSearch
              id="count-add"
              label="Add an item found here"
              placeholder="Add an item found here"
              clearOnPick
              items={others}
              onChange={(i) => {
                if (!i) return;
                setAdded((a) => [...a, i.id]);
                setArea(i.area ?? NO_AREA);
                setCurrent(i.id);
              }}
            />
          ) : null}
        </nav>
        <Card className="overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Stock item</TableHead>
                <TableHead className="text-right">Counted</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inArea.map((i) => {
                const v = typed[i.id] ?? '';
                const isCurrent = i.id === current;
                return (
                  <TableRow
                    key={i.id}
                    onClick={() => setCurrent(i.id)}
                    className="cursor-pointer"
                    aria-current={isCurrent || undefined}
                  >
                    <TableCell>
                      <div className="font-medium">{i.name}</div>
                      <div className="text-body-sm text-muted-foreground">{unitLabel(i)}</div>
                    </TableCell>
                    <TableCell className="text-right">
                      {isCurrent ? (
                        <span className="inline-flex h-5 min-w-14 items-center justify-end rounded-md border-2 border-primary px-1.5 text-title-sm tabular-nums">
                          {v || ' '}
                        </span>
                      ) : v ? (
                        <span className="font-semibold tabular-nums">{v}</span>
                      ) : (
                        <span className="text-muted-foreground">Tap to count</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
        <div className="grid content-start gap-1">
          {item ? (
            <>
              <label htmlFor="count-entry" className="text-body text-muted-foreground">
                {item.name} · {unitLabel(item)}
              </label>
              <input
                id="count-entry"
                aria-label={`Counted ${item.name}`}
                inputMode="decimal"
                autoComplete="off"
                value={typed[item.id] ?? ''}
                onChange={(e) => setTyped((t) => ({ ...t, [item.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    next();
                  }
                }}
                className="h-7 w-full rounded-lg border bg-surface px-2 text-right text-title tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <div className="grid grid-cols-3 gap-1" aria-label="Keypad">
                {['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', 'back'].map((k) => (
                  <Button
                    key={k}
                    type="button"
                    size="lg"
                    variant="outline"
                    aria-label={k === 'back' ? 'Delete' : k}
                    onClick={() => press(k)}
                  >
                    {k === 'back' ? <Delete aria-hidden /> : k}
                  </Button>
                ))}
              </div>
              <Button type="button" size="lg" onClick={next}>
                Next item
              </Button>
            </>
          ) : (
            <p className="text-body text-muted-foreground">Nothing to count here.</p>
          )}
        </div>
      </div>
      <FormError
        message={
          fetcher.data && !fetcher.data.ok
            ? fetcher.data.error
            : bad.length
              ? `${bad[0]!.name}: "${typed[bad[0]!.id]}" is not an amount`
              : null
        }
      />
      {fetcher.data?.ok && fetcher.data.message && !busy ? (
        <p role="status" className="text-body text-success">
          {fetcher.data.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1 text-body text-muted-foreground">
          <Lock className="size-2" aria-hidden /> Needs <strong>inventory:count</strong>. Anything
          left blank counts as zero only if you choose that.
        </p>
        {canCount ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {counted < mine.length ? (
              <label className="flex items-center gap-1 text-body">
                <input
                  type="checkbox"
                  checked={blankAsZero}
                  onChange={(e) => setBlankAsZero(e.target.checked)}
                  className="size-2 accent-primary"
                />
                Count the {mine.length - counted} blank as zero
              </label>
            ) : null}
            <Button size="lg" variant="outline" disabled={busy} onClick={() => send('save')}>
              Save and leave
            </Button>
            <Button
              size="lg"
              disabled={busy || bad.length > 0 || (counted < mine.length && !blankAsZero)}
              onClick={() => send('submit')}
            >
              Submit count
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

function Review({ count, items, approvers }: Props) {
  const perms = usePermissions();
  const canManage = perms.includes('inventory:manage');
  const canCount = perms.includes('inventory:count');
  const posted = count.status === 'posted';
  const review = count.review!;
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const fetcher = useFetcher<ActionResult>();
  const busy = fetcher.state !== 'idle';
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [approver, setApprover] = useState(approvers[0]?.membershipId ?? '');
  const [pin, setPin] = useState('');
  const lines = count.lines
    .filter((l) => itemOf.has(l.stockItemId))
    .sort(
      (a, b) =>
        Math.abs(b.differenceValueMinor ?? 0) - Math.abs(a.differenceValueMinor ?? 0) ||
        itemOf.get(a.stockItemId)!.name.localeCompare(itemOf.get(b.stockItemId)!.name),
    );
  const shown = showAll ? lines : lines.filter((l) => l.differenceMilli !== 0);
  const needsPin = !canManage;
  const lossOver = -review.netMinor - review.toleranceMinor;
  const send = (kind: 'post' | 'recount') =>
    fetcher.submit(
      {
        kind: kind === 'post' ? 'post-regular' : 'recount',
        ids: JSON.stringify(picked),
        approver: needsPin && (kind === 'recount' || review.needsApproval) ? approver : '',
        pin,
      },
      { method: 'post' },
    );
  const clock = useClockOf()(count.locationId);
  const title = clock.day(count.submittedAt ?? count.startedAt);

  return (
    <>
      <PageHeader
        description={`Count of ${title}${count.placeName ? `, ${count.placeName}` : ''}: ${posted ? 'posted' : 'review'}`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/inventory/counts">
                <ArrowLeft aria-hidden /> Counts
              </Link>
            </Button>
            {!posted && canCount ? (
              <>
                <Button
                  variant="outline"
                  disabled={busy || picked.length === 0}
                  onClick={() => send('recount')}
                >
                  Recount selected
                </Button>
                <Button disabled={busy} onClick={() => send('post')}>
                  <Check aria-hidden /> {review.needsApproval ? 'Approve and post' : 'Post count'}
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <InventoryTabs />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Items counted"
          value={String(lines.length)}
          detail={review.countedBy.length ? `By ${review.countedBy.join(' and ')}` : undefined}
        />
        <StatTile
          label="Different from expected"
          value={String(review.different)}
          detail={`${review.matched} matched`}
        />
        <StatTile
          label="Net difference"
          value={signedMoney(review.netMinor)}
          detail={`${review.netMinor < 0 ? 'Loss' : 'Gain'} · tolerance ${formatMoney(review.toleranceMinor)}`}
        />
        <StatTile
          label="Gains"
          value={signedMoney(review.gainMinor)}
          detail={`${lines.filter((l) => (l.differenceValueMinor ?? 0) > 0).length} items`}
        />
      </div>
      {posted ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-success-soft p-2 text-body">
          <Check className="mt-0.25 size-2 shrink-0 text-success" aria-hidden />
          <p>
            <strong>Posted</strong> on {count.entryDate} by {count.postedByName}
            {count.approvedByName ? `, approved by ${count.approvedByName}` : ''}.
          </p>
        </div>
      ) : review.needsApproval ? (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-lg bg-warning-soft p-2 text-body"
        >
          <AlertTriangle className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
          <p>
            <strong>Over the tolerance.</strong> The loss is {formatMoney(lossOver)} more than{' '}
            {formatMoney(review.toleranceMinor)}, so a manager must approve it.
            {count.submittedByName ? ` ${count.submittedByName} counted.` : ''}
          </p>
        </div>
      ) : null}
      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              {!posted ? (
                <TableHead className="w-4">
                  <span className="sr-only">Recount</span>
                </TableHead>
              ) : null}
              <TableHead>Stock item</TableHead>
              <TableHead className="text-right">Expected</TableHead>
              <TableHead className="text-right">Counted</TableHead>
              <TableHead className="text-right">Difference</TableHead>
              <TableHead className="text-right">Value</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                  Everything matched what was expected.
                </TableCell>
              </TableRow>
            ) : null}
            {shown.map((l) => {
              const i = itemOf.get(l.stockItemId)!;
              const v = l.differenceValueMinor ?? 0;
              return (
                <TableRow key={l.stockItemId}>
                  {!posted ? (
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`Recount ${i.name}`}
                        checked={picked.includes(i.id)}
                        onChange={(e) =>
                          setPicked((p) =>
                            e.target.checked ? [...p, i.id] : p.filter((x) => x !== i.id),
                          )
                        }
                        className="size-2 accent-primary"
                      />
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <div className="font-medium">{i.name}</div>
                    <div className="text-body-sm text-muted-foreground">{i.area ?? NO_AREA}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQuantity(l.expectedMilli ?? 0, i.baseUnit)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQuantity(l.countedMilli, i.baseUnit)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {signed(l.differenceMilli ?? 0, i)}
                  </TableCell>
                  <TableCell
                    className={`text-right tabular-nums ${v < 0 ? 'text-danger' : v > 0 ? 'text-success' : ''}`}
                  >
                    {signedMoney(v)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
      {review.matched > 0 ? (
        <Button
          variant="ghost"
          className="justify-self-start"
          onClick={() => setShowAll((s) => !s)}
        >
          {showAll ? 'Show differences only' : `Show the ${review.matched} matched too`}
        </Button>
      ) : null}
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <div className="grid items-start gap-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{posted ? 'What posting did' : 'What posting does'}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-body">
            <p className="flex justify-between">
              <span>Debit 5100 Waste and spoilage (losses)</span>
              <span className="tabular-nums">{formatMoney(review.lossMinor)}</span>
            </p>
            <p className="flex justify-between">
              <span>Credit 1200 / 1210 / 1220 Inventory (losses)</span>
              <span className="tabular-nums">{formatMoney(review.lossMinor)}</span>
            </p>
            <p className="flex justify-between">
              <span>Debit inventory, credit 5100 (gains)</span>
              <span className="tabular-nums">{formatMoney(review.gainMinor)}</span>
            </p>
            {!posted ? (
              <p className="text-body-sm text-muted-foreground">
                Values are at today&apos;s average cost; posting books what each difference moves
                then.
              </p>
            ) : null}
          </CardContent>
        </Card>
        {!posted && needsPin ? (
          <Card>
            <CardHeader>
              <CardTitle>Manager approval</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] gap-1">
                <Select value={approver} onValueChange={setApprover}>
                  <SelectTrigger aria-label="Approving manager">
                    <SelectValue placeholder="Choose a manager" />
                  </SelectTrigger>
                  <SelectContent>
                    {approvers.map((a) => (
                      <SelectItem key={a.membershipId} value={a.membershipId}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <input
                  type="password"
                  inputMode="numeric"
                  aria-label="Manager PIN"
                  placeholder="PIN"
                  maxLength={6}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  className="h-4.5 rounded-md border bg-surface px-1.5 text-body tracking-widest"
                />
              </div>
              <p className="text-body-sm text-muted-foreground">
                PIN of someone with <strong>inventory:manage</strong>; needed for a recount and for
                a loss over the tolerance.
              </p>
            </CardContent>
          </Card>
        ) : null}
      </div>
      {!posted ? (
        <StatusPill tone="info" className="justify-self-start">
          Submitted{count.submittedByName ? ` by ${count.submittedByName}` : ''}
        </StatusPill>
      ) : null}
    </>
  );
}
