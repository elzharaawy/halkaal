import type { PayrollPeriods } from '@tably/domain';
import {
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader, StaffTabs } from '../components/bits';
import { apiOrThrow } from '../lib/api.server';
import { PAY_RUN_PILL, periodRange, shortDay } from '../lib/payroll';
import { timesheetVenue } from '../lib/timesheets.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/payroll';

export const meta: Route.MetaFunction = () => [{ title: 'Payroll · Tably HQ' }];

export const handle: PageHandle = { section: 'Staff', title: 'Payroll' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await timesheetVenue(request, context);
  return {
    payroll: await apiOrThrow<PayrollPeriods>(context, `/businesses/${venue.businessId}/payroll`),
  };
}

export default function PayrollPage({ loaderData }: Route.ComponentProps) {
  const { payroll } = loaderData;
  return (
    <>
      <PageHeader description="Pay runs by pay period: what goes to the payroll provider and what comes back into the books." />
      <StaffTabs />
      <Table aria-label="Pay runs">
        <TableHeader>
          <TableRow>
            <TableHead>Pay period</TableHead>
            <TableHead>Pay date</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Open</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {payroll.periods.length === 0 ? (
            <TableRow>
              <TableCell colSpan={4} className="text-center text-muted-foreground">
                No pay periods yet: add one on Timesheets.
              </TableCell>
            </TableRow>
          ) : null}
          {payroll.periods.map((p) => {
            const pill = PAY_RUN_PILL[p.runStatus ?? (p.status === 'open' ? 'open' : 'ready')];
            return (
              <TableRow key={p.id}>
                <TableCell>
                  <Link to={`/payroll/${p.id}`} className="font-medium hover:underline">
                    {periodRange(p)}
                  </Link>
                </TableCell>
                <TableCell>{shortDay(p.payDate)}</TableCell>
                <TableCell>
                  <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                </TableCell>
                <TableCell className="text-right">
                  <Link to={`/payroll/${p.id}`} aria-label={`Open the pay run ${periodRange(p)}`}>
                    <ChevronRight aria-hidden className="size-2" />
                  </Link>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="text-body-sm text-muted-foreground">
        Tably sends hours, leave and tips; the payroll provider works out taxes and net pay and pays
        people. Its results come back here and are posted to the books on the pay date.
      </p>
    </>
  );
}
