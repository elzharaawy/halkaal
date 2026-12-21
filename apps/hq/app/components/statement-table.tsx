import { Card, cn, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@tably/ui';
import { Link } from 'react-router';
import { statementAmount, type StatementExtra, type StatementLine } from '../lib/statements';

/** An amount on a statement: right-aligned figures, a negative in parentheses in the danger colour. */
function StatementCell({ minor }: { minor: number }) {
  return (
    <TableCell className={cn('text-right tabular-nums', minor < 0 && 'text-danger')}>
      {statementAmount(minor)}
    </TableCell>
  );
}

/** Compact rows without rules; totals are bold with a rule above, results also sit on a band. */
const rowClass = (kind: StatementLine['kind']) =>
  cn(
    'border-b-0 [&>td]:h-4',
    kind === 'heading' && 'hover:bg-transparent',
    kind === 'total' && 'border-t font-semibold [&>td]:h-4.5',
    kind === 'result' && 'border-t bg-background font-semibold hover:bg-background [&>td]:h-4.5',
  );

/** A profit and loss or a balance sheet: headings, indented lines (linked to their ledger), totals, results. */
export function StatementTable({
  columns,
  lines,
  extras = [],
  ledgerPath,
  emptyText,
}: {
  columns: readonly { key: string; label: string }[];
  lines: readonly StatementLine[];
  extras?: readonly StatementExtra[];
  ledgerPath: (accountId: string) => string;
  /** Shown above the lines when nothing is posted. */
  emptyText?: string | null;
}) {
  const width = columns.length + extras.length + 1;
  return (
    <Card className="overflow-hidden p-0">
      <Table>
        <TableHeader>
          <TableRow className="border-b-0 [&>th]:h-4 [&>th]:text-foreground">
            <TableHead>
              <span className="sr-only">Line</span>
            </TableHead>
            {[...columns, ...extras.map((e) => ({ key: e.label, label: e.label }))].map((c) => (
              <TableHead key={c.key} className="text-right">
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {emptyText ? (
            <TableRow>
              <TableCell colSpan={width} className="py-4 text-center text-muted-foreground">
                {emptyText}
              </TableCell>
            </TableRow>
          ) : null}
          {lines.map((l) =>
            l.kind === 'heading' ? (
              <TableRow key={l.key} className={rowClass(l.kind)}>
                <TableCell
                  colSpan={width}
                  className="text-caption font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  {l.label}
                </TableCell>
              </TableRow>
            ) : (
              <TableRow key={l.key} className={rowClass(l.kind)}>
                <TableCell className={cn(l.kind === 'row' && 'pl-4')}>
                  {l.accountId ? (
                    <Link to={ledgerPath(l.accountId)} className="hover:underline">
                      {l.label}
                    </Link>
                  ) : (
                    l.label
                  )}
                </TableCell>
                {l.values.map((v, i) => (
                  <StatementCell key={columns[i]!.key} minor={v} />
                ))}
                {extras.map((e) =>
                  e.minor ? (
                    <StatementCell key={e.label} minor={e.minor(l) ?? 0} />
                  ) : (
                    <TableCell key={e.label} className="text-right tabular-nums">
                      {e.value(l)}
                    </TableCell>
                  ),
                )}
              </TableRow>
            ),
          )}
        </TableBody>
      </Table>
    </Card>
  );
}
