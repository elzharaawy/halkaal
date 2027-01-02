import type { Location, ReportSchedules } from '@tably/domain';
import { fail, type ActionResult } from '../components/bits';
import type { ScheduleContext } from '../components/report-schedules';
import { api, apiOrThrow, type Ctx } from './api.server';
import { send, text } from './bank.server';
import { readLocationId } from './session.server';

/** The schedules of a location's business (default the selected one), and who can receive one. */
export async function loadScheduling(
  request: Request,
  context: Ctx,
  locationId?: string | null,
): Promise<ScheduleContext | null> {
  const [{ locations }, saved] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    readLocationId(request),
  ]);
  const anchor =
    locations.find((l) => l.id === locationId) ??
    locations.find((l) => l.id === saved) ??
    locations[0];
  if (!anchor) return null;
  const schedules = await api<ReportSchedules>(
    context,
    `/businesses/${anchor.businessId}/report-schedules`,
  );
  if (!schedules.ok) return null;
  return {
    ...schedules.data,
    businessId: anchor.businessId,
    locations: locations
      .filter((l) => l.businessId === anchor.businessId && l.kind === 'venue')
      .map((l) => ({ id: l.id, name: l.name })),
  };
}

/** The schedule form: a new one, a change, or (intent `unschedule`) the end of one. */
export function saveSchedule(context: Ctx, form: FormData): Promise<ActionResult> | ActionResult {
  const id = text(form, 'id');
  if (id && !/^[0-9a-f-]{36}$/.test(id)) return fail('Something went wrong');
  if (form.getAll('intent').at(-1) === 'unschedule')
    return send(context, `/report-schedules/${id}`, undefined, 'DELETE');
  const membershipIds = form.getAll('membershipId').map(String);
  if (membershipIds.length === 0) return fail('Choose who gets it');
  const cadence = text(form, 'cadence');
  const body = {
    reportKey: text(form, 'reportKey'),
    locationId: text(form, 'locationId') || null,
    cadence,
    weekday: cadence === 'weekly' ? Number(text(form, 'weekday')) : null,
    minuteOfDay: Number(text(form, 'minuteOfDay')),
    covers: text(form, 'covers'),
    format: text(form, 'format'),
    membershipIds,
  };
  return id
    ? send(context, `/report-schedules/${id}`, body, 'PUT')
    : send(context, `/businesses/${text(form, 'businessId')}/report-schedules`, body);
}
