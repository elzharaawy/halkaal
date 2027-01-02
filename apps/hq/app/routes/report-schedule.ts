import type { ActionResult } from '../components/bits';
import { loadScheduling, saveSchedule } from '../lib/report-schedules.server';
import type { Route } from './+types/report-schedule';

/** What the schedule form of the Export menu needs, and where every schedule form posts. The API decides who may schedule what. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const location = new URL(request.url).searchParams.get('location');
  return { scheduling: await loadScheduling(request, context, location) };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  return saveSchedule(context, await request.formData());
}
