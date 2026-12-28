import {
  formatMinor,
  formatRate,
  invoiceTaxLabel,
  milliToDecimal,
  type CreditNote,
  type Invoice,
  type InvoiceTax,
} from '@tably/domain';
import { dayText } from './document';
import { startPdf, INK, LINE, MARGIN, MUTED } from './pdf';

/*
 * An issued invoice or credit note on paper. Everything on it comes from what was kept when it was issued, so the same
 * invoice prints the same for good; only what later credit notes gave back is on papers of their own.
 */

const FOOT = 36;
/** What, quantity, price and before tax; the last three are figures. */
const FIGURES = [70, 80, 90];

interface PaperLine {
  what: string;
  /** In small letters under it. */
  under: string[];
  figures: [string, string, string];
}
interface Paper {
  title: string;
  /** "Invoice day", "Dec 28, 2026". */
  facts: [string, string][];
  head: [string, string, string, string];
  lines: PaperLine[];
  totals: { label: string; value: string; strong?: boolean }[];
  /** Under the totals: how to pay, a note. Null title: the text alone. */
  texts: { title: string | null; text: string }[];
}

const money = (n: number) => formatMinor(n);
const rate = (t: InvoiceTax): string => `${invoiceTaxLabel(t)} on ${money(t.netMinor)}`;
const EXEMPT = (i: Invoice) =>
  i.exempt
    ? [{ title: 'No sales tax', text: `${i.exempt.reason}, certificate ${i.exempt.certificate}` }]
    : [];

function invoicePaper(i: Invoice): Paper {
  const taxed = i.taxes.length > 0;
  return {
    title: 'Invoice',
    facts: [
      ['Number', i.number!],
      ['Invoice day', dayText(i.day!)],
      ['Due', dayText(i.dueOn!)],
      ...(i.theirOrderNo ? ([['Your order number', i.theirOrderNo]] as [string, string][]) : []),
    ],
    head:
      i.kind === 'sale'
        ? ['What', 'Quantity', 'Price', 'Before tax']
        : ['Bill', 'Before tax', 'Tax', 'On your account'],
    lines:
      i.kind === 'sale'
        ? i.lines.map((l) => ({
            what: l.description,
            under: [
              ...(l.discountMinor > 0
                ? [
                    `Less ${l.discountPpm ? `${formatRate(l.discountPpm)}, ` : ''}${money(l.discountMinor)}`,
                  ]
                : []),
              ...(taxed && l.taxRatePpm === 0 ? ['No sales tax'] : []),
            ],
            figures: [milliToDecimal(l.qtyMilli), money(l.unitPriceMinor), money(l.netMinor)],
          }))
        : i.bills.map((b) => ({
            what: `Bill #${b.orderNumber}, ${dayText(b.day)}`,
            under: [`${b.locationName} · due ${dayText(b.dueOn)}`],
            figures: [money(b.netMinor), money(b.taxMinor), money(b.totalMinor)],
          })),
    totals: [
      { label: 'Before tax', value: money(i.netMinor) },
      ...i.taxes.map((t) => ({ label: rate(t), value: money(t.taxMinor) })),
      { label: 'Total', value: money(i.totalMinor), strong: true },
    ],
    texts: [
      ...(i.status === 'withdrawn'
        ? [{ title: 'Withdrawn', text: 'This invoice was taken back: do not pay it.' }]
        : []),
      ...EXEMPT(i),
      ...(i.printed!.howToPay ? [{ title: 'How to pay', text: i.printed!.howToPay }] : []),
      { title: null, text: `Please write ${i.number} with your payment.` },
      ...(i.note ? [{ title: null, text: i.note }] : []),
      { title: null, text: 'Thank you.' },
    ],
  };
}

function creditNotePaper(i: Invoice, n: CreditNote): Paper {
  return {
    title: 'Credit note',
    facts: [
      ['Number', n.number],
      ['Day', dayText(n.day)],
      ['For invoice', `${i.number}, ${dayText(i.day!)}`],
      ...(i.theirOrderNo ? ([['Your order number', i.theirOrderNo]] as [string, string][]) : []),
    ],
    head: ['What', 'Quantity', 'Tax', 'Before tax'],
    lines: n.lines.map((l) => ({
      what: l.description,
      under: [],
      figures: [milliToDecimal(l.qtyMilli), money(l.taxMinor), money(l.netMinor)],
    })),
    totals: [
      { label: 'Before tax', value: money(n.netMinor) },
      ...(n.taxMinor ? [{ label: 'Sales tax', value: money(n.taxMinor) }] : []),
      { label: 'Given back to you', value: money(n.totalMinor), strong: true },
    ],
    texts: [
      { title: 'Why', text: n.reason },
      ...EXEMPT(i),
      { title: null, text: `You owe ${money(n.totalMinor)} less than ${i.number} says.` },
    ],
  };
}

/** The invoice, or one of its credit notes, as a PDF. */
export async function invoicePdf(
  invoice: Invoice,
  opts: { creditNote?: CreditNote; madeAt?: Date } = {},
): Promise<Uint8Array> {
  if (!invoice.printed) throw new Error('A draft has no paper');
  const { seller, customer } = invoice.printed;
  const paper = opts.creditNote ? creditNotePaper(invoice, opts.creditNote) : invoicePaper(invoice);
  const number = opts.creditNote?.number ?? invoice.number!;
  const { doc, ruler, write, clean, finish } = startPdf({
    layout: 'portrait',
    title: `${paper.title} ${number}`,
    author: seller.name,
    // The same paper each time it is made.
    madeAt: opts.madeAt ?? new Date(opts.creditNote?.at ?? invoice.issued!.at),
  });
  const width = doc.page.width - 2 * MARGIN;
  const bottom = doc.page.height - MARGIN - FOOT;
  let y = MARGIN;

  type Style = { font?: 'regular' | 'bold'; size: number; color?: string };
  /** Text as typed, line by line, broken where it is too wide. Returns how far down it goes. */
  const block = (text: string, x: number, top: number, w: number, o: Style): number => {
    let at = top;
    for (const typed of text.split('\n'))
      for (const line of ruler.wrap(clean(typed), o.font ?? 'regular', o.size, w)) {
        write(line, x, at, o);
        at += o.size * 1.45;
      }
    return at;
  };
  const right = (text: string, edge: number, top: number, o: Style) =>
    write(text, edge - ruler.width(text, o.font ?? 'regular', o.size), top, o);
  const rule = (at: number, color = LINE) =>
    doc
      .moveTo(MARGIN, at)
      .lineTo(MARGIN + width, at)
      .lineWidth(0.6)
      .strokeColor(color)
      .stroke();
  const room = (need: number, onNewPage?: () => void) => {
    if (y + need <= bottom) return;
    doc.addPage();
    y = MARGIN;
    onNewPage?.();
  };

  // ── who it is from, and what it is ──
  const half = width / 2 - 12;
  const middle = MARGIN + width / 2 + 12;
  let left = block(seller.name, MARGIN, y, half, { font: 'bold', size: 14 });
  if (seller.legalName && seller.legalName !== seller.name)
    left = block(seller.legalName, MARGIN, left, half, { size: 9.5, color: MUTED });
  if (seller.address) left = block(seller.address, MARGIN, left, half, { size: 9.5, color: MUTED });
  if (seller.taxNumber)
    left = block(`Tax number ${seller.taxNumber}`, MARGIN, left, half, {
      size: 9.5,
      color: MUTED,
    });
  let side = block(paper.title, middle, y, half, { font: 'bold', size: 20 }) + 4;
  for (const [label, value] of paper.facts) {
    write(label, middle, side, { size: 9.5, color: MUTED });
    side = block(value, middle + 100, side, half - 100, { size: 9.5, font: 'bold' });
  }
  y = Math.max(left, side) + 18;

  write('Bill to', MARGIN, y, { size: 9.5, color: MUTED });
  y = block(customer.name, MARGIN, y + 14, width, { font: 'bold', size: 11 });
  if (customer.address) y = block(customer.address, MARGIN, y, width, { size: 9.5 });
  if (customer.taxNumber)
    y = block(`Tax number ${customer.taxNumber}`, MARGIN, y, width, { size: 9.5, color: MUTED });
  y += 18;

  // ── its lines ──
  const edges = FIGURES.map(
    (_, n) => MARGIN + width - FIGURES.slice(n + 1).reduce((a, b) => a + b, 0),
  );
  const first = width - FIGURES.reduce((a, b) => a + b, 0) - 12;
  const head = () => {
    const o: Style = { size: 9, color: MUTED };
    write(paper.head[0], MARGIN, y, o);
    edges.forEach((edge, n) => right(paper.head[n + 1]!, edge, y, o));
    y += 15;
    rule(y, MUTED);
    y += 7;
  };
  room(60);
  head();
  for (const l of paper.lines) {
    const what = ruler.wrap(clean(l.what), 'regular', 10, first);
    room(what.length * 14.5 + l.under.length * 12 + 10, head);
    edges.forEach((edge, n) => right(l.figures[n]!, edge, y, { size: 10 }));
    for (const line of what) {
      write(line, MARGIN, y, { size: 10 });
      y += 14.5;
    }
    for (const line of l.under) {
      write(clean(line), MARGIN, y, { size: 8.5, color: MUTED });
      y += 12;
    }
    y += 3;
    rule(y);
    y += 7;
  }

  // ── what it comes to ──
  room(paper.totals.length * 17 + 10);
  y += 4;
  for (const t of paper.totals) {
    const o: Style = t.strong ? { font: 'bold', size: 12 } : { size: 10 };
    if (t.strong) y += 3;
    right(clean(t.label), MARGIN + width - 110, y, { ...o, color: t.strong ? INK : MUTED });
    right(t.value, MARGIN + width, y, o);
    y += t.strong ? 20 : 16;
  }
  y += 14;
  for (const t of paper.texts) {
    const lines = t.text.split('\n').flatMap((x) => ruler.wrap(clean(x), 'regular', 10, width));
    room(lines.length * 14.5 + (t.title ? 16 : 0));
    if (t.title) {
      write(t.title, MARGIN, y, { font: 'bold', size: 10 });
      y += 15;
    }
    for (const line of lines) {
      write(line, MARGIN, y, { size: 10 });
      y += 14.5;
    }
    y += 8;
  }

  const { count } = doc.bufferedPageRange();
  for (let page = 0; page < count; page++) {
    doc.switchToPage(page);
    const at = doc.page.height - MARGIN - 8;
    write(clean(`${seller.name} · ${paper.title} ${number}`), MARGIN, at, {
      size: 8,
      color: MUTED,
    });
    right(`Page ${page + 1} of ${count}`, MARGIN + width, at, { size: 8, color: MUTED });
  }
  return finish();
}
