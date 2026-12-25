import {
  LAST_VISITS,
  type Segment,
  type SegmentInput,
  type Segments,
  type SegmentRules,
} from '@tably/domain';
import { redirect } from 'react-router';
import { fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow, type Ctx } from './api.server';
import { send, text } from './bank.server';
import { businessOf } from './customers.server';
import { parseMajor } from './money';

const ID = /^[0-9a-f-]{36}$/;

export async function loadSegments(request: Request, context: Ctx) {
  const { businessId } = await businessOf(request, context);
  return apiOrThrow<Segments>(context, `/businesses/${businessId}/customer-segments`);
}

/** One segment with the page's own filter and search; `all` for an export. */
export async function loadSegment(request: Request, context: Ctx, id: string, all = false) {
  const query = new URL(request.url).searchParams;
  const agreed = query.get('filter') === 'agreed';
  const q = query.get('q')?.trim() ?? '';
  const segment = await apiOrThrow<Segment>(context, `/customer-segments/${id}`, {
    query: { agreed: agreed ? '1' : null, q, all: all ? '1' : null },
  });
  return { segment, agreed, q };
}

/** The dialog's fields as rules, or what to correct. An empty box is no rule. */
export function readRules(form: FormData): SegmentRules | string {
  const whole = (key: string) => {
    const typed = text(form, key);
    return typed === '' ? null : /^\d{1,6}$/.test(typed) ? Number(typed) : undefined;
  };
  const money = (key: string) => {
    const typed = text(form, key);
    if (typed === '') return null;
    const minor = parseMajor(typed);
    return minor === null || minor < 0 ? undefined : minor;
  };
  const [periodDays, minVisits, maxVisits] = [
    whole('periodDays'),
    whole('minVisits'),
    whole('maxVisits'),
  ];
  const [minSpentMinor, maxSpentMinor] = [money('minSpent'), money('maxSpent')];
  if (periodDays === undefined || periodDays === 0) return 'Type a number of days, like 90';
  if (minVisits === undefined || maxVisits === undefined) return 'Type visits as a number, like 4';
  if (minSpentMinor === undefined || maxSpentMinor === undefined)
    return 'Type an amount, like 100.00';
  const lastVisit = LAST_VISITS.find((v) => v === text(form, 'lastVisit')) ?? 'any';
  const dated = lastVisit === 'within' || lastVisit === 'not_within';
  const lastVisitDays = dated ? whole('lastVisitDays') : null;
  if (dated && !lastVisitDays) return 'Type how many days ago the last visit was, like 60';
  return {
    periodDays,
    minVisits,
    maxVisits,
    minSpentMinor,
    maxSpentMinor,
    lastVisit,
    lastVisitDays: lastVisitDays ?? null,
  };
}

export async function segmentAction(
  request: Request,
  context: Ctx,
): Promise<ActionResult | Response> {
  const form = await request.formData();
  const id = text(form, 'id');
  if (!ID.test(id)) return fail('Something went wrong');
  if (text(form, 'intent') === 'delete') {
    const r = await api(context, `/customer-segments/${id}`, { method: 'DELETE' });
    return r.ok
      ? redirect('/customers/segments')
      : fail(r.error?.message ?? 'Something went wrong');
  }
  const rules = readRules(form);
  if (typeof rules === 'string') return fail(rules);
  const body: SegmentInput = { name: text(form, 'name'), rules };
  return text(form, 'intent') === 'edit'
    ? send(context, `/customer-segments/${id}`, body, 'PUT')
    : send(context, `/businesses/${id}/customer-segments`, body);
}
