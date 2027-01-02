import { REPORT_FORMAT_LABEL, type ReportFormat, type ReportKey } from '@tably/domain';
import {
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
} from '@tably/ui';
import {
  ChevronDown,
  Download,
  FileSpreadsheet,
  FileText,
  Mail,
  Printer,
  Sheet,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useFetcher } from 'react-router';
import type { ActionResult } from './bits';
import { ScheduleForm, type ScheduleContext } from './report-schedules';

const FORMATS: { key: ReportFormat; icon: typeof FileText }[] = [
  { key: 'csv', icon: Sheet },
  { key: 'xlsx', icon: FileSpreadsheet },
  { key: 'pdf', icon: FileText },
];

/**
 * Print and Export on every report and finance page. Print opens the PDF, every row of it, in a tab of its own: the
 * browser prints from there. Export is the page as it stands (`query` = its own filters) as CSV, Excel or PDF, and,
 * where the report can be scheduled (`report`), an e-mail schedule that starts with this report and location.
 */
export function ExportMenu({
  path,
  query,
  report,
  locationId,
}: {
  path: string;
  query: string;
  /** Null = this page cannot be scheduled: the choice is left out. */
  report: ReportKey | null;
  /** The location shown; `all` or nothing for all of them. */
  locationId?: string;
}) {
  const [scheduling, setScheduling] = useState(false);
  const href = (format: ReportFormat) => {
    const q = new URLSearchParams(query);
    q.set('format', format);
    return `${path}?${q.toString()}`;
  };
  return (
    <>
      <Button asChild>
        <a href={`${href('pdf')}&print=1`} target="_blank" rel="noreferrer">
          <Printer aria-hidden /> Print
        </a>
      </Button>
      <Menu>
        <MenuTrigger asChild>
          <Button>
            <Download aria-hidden /> Export <ChevronDown aria-hidden />
          </Button>
        </MenuTrigger>
        <MenuContent>
          {FORMATS.map((f) => (
            <MenuItem key={f.key} asChild>
              <a href={href(f.key)} download>
                <f.icon aria-hidden /> {REPORT_FORMAT_LABEL[f.key]}
              </a>
            </MenuItem>
          ))}
          {report ? (
            <MenuItem onSelect={() => setScheduling(true)}>
              <Mail aria-hidden /> Email schedule…
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
      {report && scheduling ? (
        <NewSchedule
          report={report}
          locationId={locationId && locationId !== 'all' ? locationId : null}
          onClose={() => setScheduling(false)}
        />
      ) : null}
    </>
  );
}

/** A new schedule from a report's own page. Who can receive one is asked only when it opens. */
function NewSchedule({
  report,
  locationId,
  onClose,
}: {
  report: ReportKey;
  locationId: string | null;
  onClose: () => void;
}) {
  const options = useFetcher<{ scheduling: ScheduleContext | null }>();
  const save = useFetcher<ActionResult>();
  const { load } = options;
  useEffect(() => {
    void load(`/report-schedule${locationId ? `?location=${locationId}` : ''}`);
  }, [load, locationId]);
  const data = options.data?.scheduling;
  const saved = save.data?.ok === true;
  return (
    <Modal open onOpenChange={(open) => (open ? null : onClose())}>
      <ModalContent
        title={saved ? 'Schedule saved' : 'Schedule a report'}
        description="Sent by email as a file, with a link to the report in HQ."
      >
        {saved ? (
          <>
            <p className="text-body">
              You can change or stop it under{' '}
              <Link to="/reports" className="text-primary hover:underline">
                Reports &gt; Scheduled
              </Link>
              .
            </p>
            <ModalFooter>
              <ModalClose asChild>
                <Button>Done</Button>
              </ModalClose>
            </ModalFooter>
          </>
        ) : data ? (
          <ScheduleForm data={data} schedule={null} start={{ report, locationId }} fetcher={save} />
        ) : options.data ? (
          <p className="text-body text-danger">The schedules could not be loaded. Try again.</p>
        ) : (
          <p className="text-body text-muted-foreground">Loading…</p>
        )}
      </ModalContent>
    </Modal>
  );
}
