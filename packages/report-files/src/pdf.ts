import { type ReportTable } from '@tably/domain';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import PDFDocument from 'pdfkit';
import {
  columnsOf,
  fileTables,
  numericColumns,
  shownText,
  timeText,
  type ReportDocument,
} from './document';

/*
 * A report as a PDF to print or send: logo, business, location and days, then its tables with totals. The head of a
 * table is repeated on every page it runs over. The font is embedded (Inter: Latin with every accent, Greek, Cyrillic
 * and Vietnamese); a script it lacks (Arabic, Chinese, emoji) shows as empty boxes.
 */

export const INK = '#0F172A';
export const MUTED = '#64748B';
export const LINE = '#E2E8F0';
const HEAD = '#F1F5F9';
export const MARGIN = 40;
const FOOTER = 28;
const PAD = 5;
/** More columns than this read better on a page turned sideways. */
const PORTRAIT_COLUMNS = 7;
/** A cell with a very long text stops here: a row must fit on a page. */
const MAX_LINES = 24;

let fonts: { regular: Buffer; bold: Buffer } | null = null;
/** Read once, on the first PDF. The package is a dependency of the apps too, so their bundles find it. */
function loadFonts() {
  if (fonts) return fonts;
  const { resolve } = createRequire(import.meta.url);
  const read = (file: string) => readFileSync(resolve(`@expo-google-fonts/inter/${file}`));
  fonts = {
    regular: read('400Regular/Inter_400Regular.ttf'),
    bold: read('600SemiBold/Inter_600SemiBold.ttf'),
  };
  return fonts;
}

type Font = 'regular' | 'bold';

/**
 * Figures all as wide as each other and no kerning, so columns of amounts line up and a text is as wide as its
 * characters add up to. (Fontkit takes an object to turn a feature off; the types only know the list.)
 */
const SHAPING = {
  features: { tnum: true, kern: false, calt: false } as unknown as PDFKit.Mixins.OpenTypeFeatures[],
};

const clean = (text: string) =>
  text
    .replace(/\p{Surrogate}/gu, '\uFFFD')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F\u2028\u2029\s]+/g, ' ')
    .trim();

/** Widths of text, from each character's own (measured once): a long report has a hundred thousand cells. */
class Ruler {
  private readonly widths = { regular: new Map<string, number>(), bold: new Map<string, number>() };
  constructor(private readonly doc: PDFKit.PDFDocument) {}

  width(text: string, font: Font, size: number): number {
    const known = this.widths[font];
    let em = 0;
    for (const ch of text) {
      let w = known.get(ch);
      if (w === undefined) {
        w = this.doc.font(font).fontSize(100).widthOfString(ch, SHAPING) / 100;
        known.set(ch, w);
      }
      em += w;
    }
    return em * size;
  }

  /** Lines no wider than `width`, broken between words, or inside one that is too long. */
  wrap(text: string, font: Font, size: number, width: number): string[] {
    if (this.width(text, font, size) <= width) return [text];
    const lines: string[] = [];
    let line = '';
    for (let word of text.split(' ')) {
      const joined = line ? `${line} ${word}` : word;
      if (this.width(joined, font, size) <= width) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      while (this.width(word, font, size) > width) {
        const chars = [...word];
        let n = 1;
        let used = this.width(chars[0]!, font, size);
        while (n < chars.length) {
          used += this.width(chars[n]!, font, size);
          if (used > width) break;
          n++;
        }
        if (n >= chars.length) break;
        lines.push(chars.slice(0, n).join(''));
        word = chars.slice(n).join('');
      }
      line = word;
    }
    if (line) lines.push(line);
    if (lines.length > MAX_LINES) return [...lines.slice(0, MAX_LINES - 1), '…'];
    return lines;
  }
}

interface Row {
  cells: string[];
  kind: 'row' | 'heading' | 'total' | 'head';
}

/** A page to write on: the font, its ruler, and `finish` for the file. */
export function startPdf(o: {
  layout: 'landscape' | 'portrait';
  title: string;
  author: string;
  madeAt: Date;
}) {
  const doc = new PDFDocument({
    size: 'LETTER',
    layout: o.layout,
    margin: 0,
    bufferPages: true,
    autoFirstPage: true,
    info: {
      Title: clean(o.title),
      Author: clean(o.author),
      Creator: 'Tably',
      CreationDate: o.madeAt,
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  const { regular, bold } = loadFonts();
  doc.registerFont('regular', regular);
  doc.registerFont('bold', bold);
  const ruler = new Ruler(doc);
  const write = (
    text: string,
    x: number,
    top: number,
    o: { font?: Font; size: number; color?: string },
  ) =>
    doc
      .font(o.font ?? 'regular')
      .fontSize(o.size)
      .fillColor(o.color ?? INK)
      .text(text, x, top, { ...SHAPING, lineBreak: false });
  const finish = async () => {
    doc.end();
    await done;
    return new Uint8Array(Buffer.concat(chunks));
  };
  return { doc, ruler, write, clean, finish };
}

/** The report as a PDF file. */
export async function reportPdf(report: ReportDocument): Promise<Uint8Array> {
  const tables = fileTables(report);
  const madeAt = report.madeAt ?? new Date();
  const { doc, ruler, write, finish } = startPdf({
    layout: tables.some((t) => columnsOf(t) > PORTRAIT_COLUMNS) ? 'landscape' : 'portrait',
    title: `${report.title}, ${report.location}, ${report.period}`,
    author: report.business,
    madeAt,
  });
  const full = doc.page.width - 2 * MARGIN;
  const bottom = doc.page.height - MARGIN - FOOTER;
  let y = MARGIN;

  const paragraph = (
    text: string,
    width: number,
    o: { font?: Font; size: number; color?: string },
    left = MARGIN,
  ) => {
    for (const line of ruler.wrap(clean(text), o.font ?? 'regular', o.size, width)) {
      write(line, left, y, o);
      y += o.size * 1.4;
    }
  };

  // ── what the report is ──
  const LOGO = { width: 150, height: 60 };
  let beside = 0;
  if (report.logo) {
    try {
      doc.image(Buffer.from(report.logo), doc.page.width - MARGIN - LOGO.width, MARGIN, {
        fit: [LOGO.width, LOGO.height],
        align: 'right',
      });
      beside = LOGO.width + 16;
    } catch {
      // A picture that cannot be read must not cost anybody the report.
    }
  }
  paragraph(report.business, full - beside, { font: 'bold', size: 11 });
  y += 2;
  paragraph(report.title, full - beside, { font: 'bold', size: 18 });
  y += 2;
  paragraph([report.location, report.period].filter(Boolean).join(' · '), full - beside, {
    size: 10,
    color: MUTED,
  });
  for (const line of [...(report.filters ?? []), ...(report.notes ?? [])])
    paragraph(line, full - beside, { size: 10, color: MUTED });
  if (beside) y = Math.max(y, MARGIN + LOGO.height);
  y += 12;

  // ── its tables ──
  for (const table of tables) {
    const columns = columnsOf(table);
    const right = numericColumns(table, columns);
    const texts = table.rows.map((r): Row => ({
      kind: r.kind ?? 'row',
      cells: r.cells.map((c) => {
        const text = clean(shownText(c, report.timezone));
        // A date stays on one line; a time may go under it.
        return typeof c === 'string' ? text : text.replace(/ (?!\d{1,2}:\d\d)/g, '\u00A0');
      }),
    }));
    const head: Row | null = table.head.length
      ? { kind: 'head', cells: table.head.map(clean) }
      : null;
    const { widths, size } = columnWidths(
      ruler,
      table,
      head ? [head, ...texts] : texts,
      right,
      full,
    );
    const lineHeight = size * 1.4;
    const measure = (r: Row) => {
      const font: Font = r.kind === 'row' ? 'regular' : 'bold';
      // A heading may run over the empty cells beside it.
      const cells = r.cells.map((text, c) =>
        text === ''
          ? []
          : ruler.wrap(text, font, size, (r.kind === 'heading' ? full : widths[c]!) - 2 * PAD),
      );
      const lines = Math.max(1, ...cells.map((l) => l.length));
      return { cells, font, height: lines * lineHeight + 7 };
    };
    const total = widths.reduce((a, b) => a + b, 0);
    const draw = (r: Row, m: ReturnType<typeof measure>) => {
      if (r.kind === 'head') doc.rect(MARGIN, y, total, m.height).fill(HEAD);
      let x = MARGIN;
      m.cells.forEach((lines, c) => {
        lines.forEach((line, n) => {
          const left = right[c] ? x + widths[c]! - PAD - ruler.width(line, m.font, size) : x + PAD;
          write(line, left, y + 3.5 + n * lineHeight, { font: m.font, size });
        });
        x += widths[c]!;
      });
      const edge = r.kind === 'total' ? y : y + m.height;
      doc
        .moveTo(MARGIN, edge)
        .lineTo(MARGIN + total, edge)
        .lineWidth(r.kind === 'total' ? 0.8 : 0.5)
        .strokeColor(r.kind === 'total' ? MUTED : LINE)
        .stroke();
      y += m.height;
    };

    const headSize = head ? measure(head) : null;
    const first = texts[0] ? measure(texts[0]).height : lineHeight + 7;
    const title = tables.length > 1 || table.title !== report.title;
    // A table's name never stands alone at the foot of a page.
    if (y + (title ? 22 : 0) + (headSize?.height ?? 0) + first > bottom) {
      doc.addPage();
      y = MARGIN;
    }
    if (title) paragraph(table.title, full, { font: 'bold', size: 12 });
    if (title) y += 4;
    if (head) draw(head, headSize!);
    for (const [n, r] of texts.entries()) {
      // A long report must not hold up everybody else's requests.
      if (n % 200 === 199) await setImmediate();
      const m = measure(r);
      if (y + m.height > bottom) {
        doc.addPage();
        y = MARGIN;
        if (head) draw(head, headSize!);
      }
      draw(r, m);
    }
    if (texts.length === 0) {
      write('Nothing to show.', MARGIN + PAD, y + 4, { size, color: MUTED });
      y += lineHeight + 7;
    }
    y += 18;
  }

  // ── the foot of every page ──
  const { count } = doc.bufferedPageRange();
  const made = `Made ${timeText(madeAt.toISOString(), report.timezone)}`;
  const about = clean(`${report.business} · ${report.title} · ${report.period}`);
  const at = doc.page.height - MARGIN - 8;
  for (let page = 0; page < count; page++) {
    doc.switchToPage(page);
    const no = `Page ${page + 1} of ${count}`;
    const end = `${made} · ${no}`;
    const width = ruler.width(end, 'regular', 8);
    write(ruler.wrap(about, 'regular', 8, full - width - 16)[0]!, MARGIN, at, {
      size: 8,
      color: MUTED,
    });
    write(end, doc.page.width - MARGIN - width, at, { size: 8, color: MUTED });
  }
  return finish();
}

/**
 * How wide each column is: what its longest text needs; when that is more than the page, columns of words give way
 * (they wrap) and amounts keep theirs, in smaller letters if it takes that.
 */
function columnWidths(
  ruler: Ruler,
  table: ReportTable,
  rows: readonly Row[],
  right: readonly boolean[],
  full: number,
): { widths: number[]; size: number } {
  const columns = right.length;
  for (const size of [9, 8, 7, 6]) {
    const wanted = new Array<number>(columns).fill(0);
    /** The least a column of words may shrink to: its longest word, within reason. */
    const least = new Array<number>(columns).fill(0);
    for (const r of rows) {
      if (r.kind === 'heading') continue;
      const font: Font = r.kind === 'row' ? 'regular' : 'bold';
      r.cells.forEach((text, c) => {
        if (text === '') return;
        const width = ruler.width(text, font, size) + 2 * PAD + 0.5;
        if (width > wanted[c]!) wanted[c] = width;
        if (right[c] && r.kind !== 'head') least[c] = Math.max(least[c]!, width);
        else if (width > least[c]!)
          for (const word of text.split(' '))
            least[c] = Math.max(
              least[c]!,
              Math.min(110 * (size / 9), ruler.width(word, font, size) + 2 * PAD + 0.5),
            );
      });
    }
    const sum = (w: readonly number[]) => w.reduce((a, b) => a + b, 0);
    const need = sum(wanted);
    if (need <= full) {
      // Room to spare: a table fills the page, except a list of labels and values.
      const spare = table.head.length ? (full - need) / columns : 0;
      return { widths: wanted.map((w) => w + spare), size };
    }
    const floor = sum(least);
    if (floor <= full || size === 6) {
      if (floor > full) return { widths: least.map((w) => (w * full) / floor), size };
      // What is left goes to the columns by how much more they want.
      const share = (full - floor) / (need - floor);
      return { widths: wanted.map((w, c) => least[c]! + (w - least[c]!) * share), size };
    }
  }
  throw new Error('unreachable');
}
