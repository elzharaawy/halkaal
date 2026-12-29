import {
  ASSET_KIND_LABEL,
  ASSET_KINDS,
  ASSET_STATUS_LABEL,
  dueLosses,
  journalRef,
  lossMonth,
  monthLabel,
  type AssetDetail,
  type DisposalKind,
} from '@tably/domain';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  Modal,
  ModalContent,
  ModalTrigger,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  useDialogState,
  usePermissions,
  useRecordId,
} from '../components/bits';
import { ChoiceCard } from '../components/choice-card';
import { useClockOf } from '../components/location-clock';
import { DialogButtons, UndoDialog } from '../components/money-bar';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { assetAction } from '../lib/assets.server';
import { parseMajor } from '../lib/money';
import { day, money } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/fixed-asset';

const nameOf = (d: unknown) => (d as { detail?: AssetDetail } | undefined)?.detail?.asset.name;

export const meta: Route.MetaFunction = ({ loaderData }) => [
  { title: `${nameOf(loaderData) ?? 'Asset'} · Tably HQ` },
];
export const handle: PageHandle = {
  section: 'Finance · Fixed assets',
  title: 'Asset',
  titleFrom: (d) => nameOf(d) ?? null,
};

export async function loader({ context, params }: Route.LoaderArgs) {
  return {
    detail: await apiOrThrow<AssetDetail>(
      context,
      `/fixed-assets/${encodeURIComponent(params.assetId)}`,
    ),
  };
}

export async function action({ request, context, params }: Route.ActionArgs) {
  return assetAction(request, context, params.assetId);
}

function EditDialog({ asset }: { asset: AssetDetail['asset'] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Edit…</Button>
      </ModalTrigger>
      <ModalContent
        title="Edit the asset"
        description="Each change is kept. Its cost, value at the end and months cannot change: undo it and add it again."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="edit" />
          <TextField
            id="edit-name"
            name="name"
            label="Name"
            defaultValue={asset.name}
            maxLength={80}
            required
          />
          <Field label="Kind" htmlFor="edit-kind">
            <select id="edit-kind" name="kind" className={selectClass} defaultValue={asset.kind}>
              {ASSET_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ASSET_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <TextField
            id="edit-note"
            name="note"
            label="Note"
            defaultValue={asset.note}
            maxLength={200}
          />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>Save</DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function SellDialog({ detail: d }: { detail: AssetDetail }) {
  const { asset: a } = d;
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  const [kind, setKind] = useState<DisposalKind>('sold');
  const [on, setOn] = useState(d.notBefore > d.today ? d.notBefore : d.today);
  const [paid, setPaid] = useState('');
  const month = on.slice(0, 7);
  // Months that ended and are not posted yet go first.
  const due = dueLosses(
    {
      costMinor: a.boughtMinor,
      endValueMinor: d.endValueMinor,
      lostBeforeMinor: d.lostBeforeMinor,
      months: a.months,
      firstMonth: a.firstMonth,
    },
    a.monthsPosted,
    d.today,
    month,
  ).reduce((n, m) => n + m.amountMinor, 0);
  const left = a.leftMinor - due;
  const paidMinor = kind === 'sold' ? (parseMajor(paid || '0') ?? 0) : 0;
  const result = paidMinor - left;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>Sold or scrapped…</Button>
      </ModalTrigger>
      <ModalContent
        title="Sold or scrapped"
        description={`${a.name} · ${money(a.leftMinor)} is left.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="dispose" />
          <input type="hidden" name="id" value={id} />
          <fieldset className="grid gap-1">
            <legend className="sr-only">What happened to it</legend>
            <ChoiceCard
              name="kind"
              value="sold"
              checked={kind === 'sold'}
              onChoose={() => setKind('sold')}
              title="Sold"
            />
            <ChoiceCard
              name="kind"
              value="scrapped"
              checked={kind === 'scrapped'}
              onChoose={() => setKind('scrapped')}
              title="Scrapped, lost or given away"
            />
          </fieldset>
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              id="sell-day"
              name="entryDate"
              type="date"
              label="Day"
              value={on}
              min={d.notBefore}
              max={d.today}
              onChange={(e) => setOn(e.target.value)}
              hint={d.lockedThrough ? `Books are locked to ${day(d.lockedThrough)}` : undefined}
              required
            />
            {kind === 'sold' ? (
              <TextField
                id="sell-paid"
                name="paid"
                label="Paid into the bank"
                inputMode="decimal"
                placeholder="0.00"
                value={paid}
                onChange={(e) => setPaid(e.target.value)}
              />
            ) : null}
          </div>
          <TextField id="sell-why" name="reason" label="Why" maxLength={200} required />
          <dl aria-label="What it does" className="grid gap-0.5 text-body tabular-nums">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Left in the books</dt>
              <dd>{money(left)}</dd>
            </div>
            {kind === 'sold' ? (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Paid into the bank</dt>
                <dd>{money(0 - paidMinor)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between border-t pt-1 text-body-lg font-semibold">
              <dt>
                {result > 0 ? 'Gain' : 'Loss'}, on {d.accounts.result.code}
              </dt>
              <dd>{money(Math.abs(result))}</dd>
            </div>
          </dl>
          <p className="text-body-sm text-muted-foreground">
            {on ? `${monthLabel(month)} posts nothing any more. ` : ''}Sales tax on used equipment
            is not worked out here: ask your accountant.
          </p>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>
            {kind === 'sold' ? 'Record it as sold' : 'Record it as scrapped'}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function FixedAssetPage({ loaderData }: Route.ComponentProps) {
  const { detail: d } = loaderData;
  const { asset: a, disposal, undone } = d;
  const canManage = usePermissions().includes('assets:manage');
  const clock = useClockOf()(a.locationId);
  return (
    <div className="grid gap-3">
      <PageHeader
        description={[ASSET_KIND_LABEL[a.kind], a.locationName, a.note].filter(Boolean).join(' · ')}
        actions={
          !canManage || undone ? undefined : disposal ? (
            <UndoDialog
              path={`/asset-disposals/${disposal.id}`}
              what={disposal.kind === 'sold' ? 'the sale' : 'the scrapping'}
              outline
            />
          ) : (
            <>
              <EditDialog key={`${a.name}|${a.kind}|${a.note}`} asset={a} />
              <UndoDialog path={`/fixed-assets/${a.id}`} what="this asset" outline />
              <SellDialog detail={d} />
            </>
          )
        }
      />
      {undone ? (
        <p role="status" className="rounded-md bg-warning-soft px-2 py-1.5 text-body text-warning">
          Undone on {day(undone.on)} by {undone.byName}: {undone.reason}. Everything it posted has
          its opposite.
        </p>
      ) : disposal ? (
        <p role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body text-info">
          {ASSET_STATUS_LABEL[a.status]} on {day(disposal.day)}
          {disposal.kind === 'sold' ? ` for ${money(disposal.paidMinor)}` : ''} by {disposal.byName}
          : {disposal.reason}.{' '}
          {disposal.resultMinor === 0
            ? 'No gain or loss.'
            : `${disposal.resultMinor > 0 ? 'Gain' : 'Loss'} of ${money(Math.abs(disposal.resultMinor))} on ${d.accounts.result.code}.`}
        </p>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Cost"
          value={money(a.boughtMinor)}
          detail={`On the books since ${day(a.onBooksFrom)}`}
        />
        <StatTile
          label="Lost in value"
          value={money(a.lostMinor)}
          detail={a.months === 0 ? 'It keeps its value' : `${a.monthsPosted} of ${a.months} months`}
        />
        <StatTile
          label="Left"
          value={money(a.leftMinor)}
          detail={
            a.months === 0 || a.status !== 'in_use'
              ? undefined
              : `${money(d.endValueMinor)} at the end`
          }
        />
        <StatTile
          label="Each month"
          value={money(a.nextLossMinor)}
          detail={
            a.nextLossMinor === 0
              ? 'Nothing more to post'
              : a.nextLossMinor === d.lastLossMinor
                ? `Until ${monthLabel(lossMonth(a, a.months))}`
                : `The last one ${money(d.lastLossMinor)}, in ${monthLabel(lossMonth(a, a.months))}`
          }
        />
      </div>
      <div className="grid items-start gap-3 xl:grid-cols-[3fr_2fr]">
        <Card role="region" aria-label="What it posted" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>What it posted</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead>What</TableHead>
                <TableHead>Entry</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Left</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...d.entries].reverse().map((e) => (
                <TableRow key={`${e.entryId}-${e.what}`}>
                  <TableCell className="whitespace-nowrap">{day(e.day)}</TableCell>
                  <TableCell>
                    {e.what}
                    {e.lateOf ? (
                      <div className="text-body-sm text-muted-foreground">
                        Late: {day(e.lateOf)} was locked
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Link
                      to={`/finance/journal/${e.entryId}`}
                      className="text-primary hover:underline"
                    >
                      {journalRef(e.entryNo)}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{money(e.amountMinor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(e.leftMinor)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {d.line ? (
            <p className="border-t px-2 py-1.5 text-body-sm text-muted-foreground">
              Bought on{' '}
              <Link
                to={
                  d.line.billId
                    ? `/purchasing/bills/${d.line.billId}`
                    : `/finance/journal/${d.line.entryId}`
                }
                className="text-primary hover:underline"
              >
                {d.line.description}
              </Link>
              , {day(d.line.day)}.
            </p>
          ) : null}
        </Card>
        <Card role="region" aria-label="Who did what" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Who did what</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>What</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.history.map((h, i) => (
                <TableRow key={i}>
                  <TableCell className="whitespace-nowrap">{clock.dayTime(h.at)}</TableCell>
                  <TableCell>{h.byName}</TableCell>
                  <TableCell>{h.what}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </div>
    </div>
  );
}
