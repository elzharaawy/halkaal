import { parseMajor } from '@tably/domain';

/** The purchase order a form describes (the lines travel as JSON in `payload`); a message when it is not valid. */
export function readPurchaseOrderForm(form: FormData): { body: object } | { error: string } {
  let payload: { supplierId?: string; lines?: { orderedMilli: number | null }[] };
  try {
    payload = JSON.parse(String(form.get('payload') ?? '{}'));
  } catch {
    return { error: 'The order could not be read' };
  }
  if (!payload.supplierId) return { error: 'Choose a supplier' };
  if (!payload.lines || payload.lines.length === 0) return { error: 'Add at least one line' };
  if (payload.lines.some((l) => !l.orderedMilli || l.orderedMilli <= 0))
    return { error: 'Every line needs a quantity, like 2 or 1.5' };
  const extraText = String(form.get('extra') ?? '').trim();
  const extra = extraText === '' ? 0 : parseMajor(extraText);
  if (extra === null) return { error: 'Tax and delivery is an amount like 14.20' };
  return {
    body: {
      ...payload,
      expectedDate: String(form.get('expectedDate') ?? '') || null,
      notes: String(form.get('notes') ?? '').trim() || null,
      extraMinor: extra,
    },
  };
}
