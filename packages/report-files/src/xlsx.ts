import { looksLikeFormula, type ReportCell, type ReportTable } from '@tably/domain';
import { strToU8, zipSync } from 'fflate';
import {
  columnsOf,
  fileTables,
  isNumeric,
  numericColumns,
  shownText,
  wallClock,
  type ReportDocument,
} from './document';

/*
 * An Excel workbook (Office Open XML, ECMA-376) with a sheet per table. Every text is an inline string and nothing is
 * ever written as a formula (<f>), so what people typed cannot run; amounts, counts, dates and times are real numbers
 * with a format.
 */

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
/** The most text one cell takes. */
const MAX_TEXT = 32_767;
const DAY_MS = 86_400_000;
/** Excel counts days from 1899-12-30: 25,569 of them to 1970-01-01. */
const serial = (ms: number) => ms / DAY_MS + 25_569;

/** Text for XML: what XML 1.0 forbids is dropped, and Excel's own `_x0041_` escapes stay as typed. */
export function xmlText(text: string): string {
  return (
    text
      .slice(0, MAX_TEXT)
      .replace(/\p{Surrogate}/gu, '\uFFFD')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/\r/g, '&#13;')
  );
}

/** "A", "Z", "AA" for column 0, 25, 26. */
export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Sheet names: at most 31 characters, none of : \ / ? * [ ], no ' at either end, no two alike. */
export function sheetNames(titles: readonly string[]): string[] {
  const used = new Set<string>();
  return titles.map((title) => {
    const base =
      title
        .replace(/[:\\/?*[\]]/g, ' ')
        .replace(/^'+|'+$/g, '')
        .trim()
        .slice(0, 31) || 'Sheet';
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const end = ` ${n}`;
      name = base.slice(0, 31 - end.length) + end;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

interface Look {
  format?: string;
  font?: 'bold' | 'title' | 'muted';
  fill?: boolean;
  line?: boolean;
  right?: boolean;
  /** Shows the text as text even when somebody edits the cell. */
  quoted?: boolean;
}
const FONTS = { plain: 0, bold: 1, title: 2, muted: 3 } as const;

/** Collects the looks used; a cell names one by its number. */
class Styles {
  private readonly looks = new Map<string, number>([['{}', 0]]);
  private readonly formats = new Map<string, number>();
  private readonly xfs: string[] = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  ];

  id(look: Look): number {
    const key = JSON.stringify(look);
    const known = this.looks.get(key);
    if (known !== undefined) return known;
    let format = 0;
    if (look.format) {
      // Our own formats start at 164.
      format = this.formats.get(look.format) ?? 164 + this.formats.size;
      this.formats.set(look.format, format);
    }
    const id = this.xfs.length;
    this.xfs.push(
      `<xf numFmtId="${format}" fontId="${FONTS[look.font ?? 'plain']}" fillId="${look.fill ? 2 : 0}" ` +
        `borderId="${look.line ? 1 : 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"` +
        `${look.quoted ? ' quotePrefix="1"' : ''}` +
        `${look.right ? ' applyAlignment="1"><alignment horizontal="right"/></xf>' : '/>'}`,
    );
    this.looks.set(key, id);
    return id;
  }

  xml(): string {
    const formats = [...this.formats]
      .map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${xmlText(code)}"/>`)
      .join('');
    const font = (extra: string, size = 11, color = 'FF0F172A') =>
      `<font>${extra}<sz val="${size}"/><color rgb="${color}"/><name val="Calibri"/><family val="2"/></font>`;
    const none = '<left/><right/><top/><bottom/><diagonal/>';
    return (
      `${XML}<styleSheet xmlns="${MAIN}">` +
      (formats ? `<numFmts count="${this.formats.size}">${formats}</numFmts>` : '') +
      `<fonts count="4">${font('')}${font('<b/>')}${font('<b/>', 14)}${font('', 11, 'FF64748B')}</fonts>` +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      `<borders count="2"><border>${none}</border>` +
      '<border><left/><right/><top style="thin"><color rgb="FF64748B"/></top><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
    );
  }
}

const MONEY = (per = '') => {
  const amount = `"$"#,##0.00${per ? `"${per}"` : ''}`;
  return `${amount};\\-${amount}`;
};

/** The number a cell holds and its format; null for text. */
function numberOf(cell: ReportCell, timezone: string): { value: number; format: string } | null {
  if (typeof cell === 'string') return null;
  switch (cell.type) {
    case 'money':
      return { value: cell.minor / 100, format: MONEY(cell.per ? ` / ${cell.per}` : '') };
    case 'number':
      return {
        value: Number(cell.value.toFixed(cell.decimals)),
        format: cell.decimals ? `#,##0.${'0'.repeat(cell.decimals)}` : '#,##0',
      };
    case 'percent':
      return { value: cell.value, format: '0.0%' };
    case 'quantity': {
      // Weights and volumes all in kg and L, so a column adds up.
      if (cell.unit === 'each') {
        const value = cell.milli / 1_000;
        return { value, format: Number.isInteger(value) ? '#,##0' : '#,##0.0##' };
      }
      return {
        value: cell.milli / 1_000_000,
        format: `#,##0.000" ${cell.unit === 'g' ? 'kg' : 'L'}"`,
      };
    }
    case 'day':
      return { value: serial(Date.parse(`${cell.day}T00:00:00Z`)), format: 'mmm d, yyyy' };
    case 'time': {
      const at = serial(wallClock(cell.at, cell.timezone ?? timezone));
      return cell.dateOnly
        ? { value: Math.floor(at), format: 'mmm d, yyyy' }
        : { value: at, format: 'mmm d, yyyy h:mm AM/PM' };
    }
  }
}

function sheetXml(doc: ReportDocument, table: ReportTable, styles: Styles): string {
  const rows: string[] = [];
  const textCell = (ref: string, text: string, look: Look) =>
    text === ''
      ? look.fill || look.line
        ? `<c r="${ref}" s="${styles.id(look)}"/>`
        : ''
      : `<c r="${ref}" s="${styles.id(looksLikeFormula(text) ? { ...look, quoted: true } : look)}" t="inlineStr">` +
        `<is><t xml:space="preserve">${xmlText(text)}</t></is></c>`;
  const cellXml = (cell: ReportCell, c: number, look: Look) => {
    const ref = `${columnName(c)}${rows.length + 1}`;
    const n = numberOf(cell, doc.timezone);
    return n
      ? `<c r="${ref}" s="${styles.id({ ...look, format: n.format })}"><v>${n.value}</v></c>`
      : textCell(ref, cell as string, look);
  };
  const push = (cells: readonly ReportCell[], look: (c: number) => Look) =>
    rows.push(
      `<row r="${rows.length + 1}">${cells.map((cell, c) => cellXml(cell, c, look(c))).join('')}</row>`,
    );

  push([doc.title === table.title ? doc.title : `${doc.title}: ${table.title}`], () => ({
    font: 'title',
  }));
  for (const line of [
    [doc.business, doc.location].filter(Boolean).join(' · '),
    doc.period,
    ...(doc.filters ?? []),
    ...(doc.notes ?? []),
  ])
    push([line], () => ({ font: 'muted' }));
  rows.push(`<row r="${rows.length + 1}"/>`);

  const columns = columnsOf(table);
  const numeric = numericColumns(table, columns);
  let frozen = 0;
  if (table.head.length) {
    push(table.head, (c) => ({ font: 'bold', fill: true, right: numeric[c] }));
    frozen = rows.length;
  }
  for (const r of table.rows)
    push(r.cells, () =>
      r.kind === 'total'
        ? { font: 'bold', line: true }
        : r.kind === 'heading'
          ? { font: 'bold' }
          : {},
    );

  // Wide enough for what a column shows, within reason.
  const widths = Array.from({ length: columns }, (_, c) => {
    let width = (table.head[c] ?? '').length;
    for (const r of table.rows) {
      const cell = r.cells[c];
      if (cell !== undefined)
        width = Math.max(width, shownText(cell, doc.timezone).length + (isNumeric(cell) ? 1 : 0));
    }
    return Math.min(60, Math.max(9, width + 2));
  });
  return (
    `${XML}<worksheet xmlns="${MAIN}">` +
    `<sheetViews><sheetView workbookViewId="0"${frozen ? '' : '/>'}` +
    (frozen
      ? `><pane ySplit="${frozen}" topLeftCell="A${frozen + 1}" activePane="bottomLeft" state="frozen"/></sheetView>`
      : '') +
    '</sheetViews><sheetFormatPr defaultRowHeight="15"/>' +
    `<cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    '<pageSetup orientation="landscape"/></worksheet>'
  );
}

/** The report as an .xlsx file. */
export function reportXlsx(doc: ReportDocument): Uint8Array {
  const tables = fileTables(doc);
  const names = sheetNames(tables.map((t) => t.title));
  const styles = new Styles();
  const sheets = tables.map((t) => sheetXml(doc, t, styles));
  const made = (doc.madeAt ?? new Date()).toISOString().replace(/\.\d+Z$/, 'Z');
  const each = (f: (n: number, i: number) => string) => sheets.map((_, i) => f(i + 1, i)).join('');
  const files: Record<string, string> = {
    '[Content_Types].xml':
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      `${each((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)}</Types>`,
    '_rels/.rels':
      `${XML}<Relationships xmlns="${PACKAGE}/relationships">` +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>` +
      `<Relationship Id="rId2" Type="${PACKAGE}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    'docProps/core.xml':
      `${XML}<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" ` +
      'xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${xmlText(doc.title)}</dc:title><dc:creator>Tably</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${made}</dcterms:created></cp:coreProperties>`,
    'xl/workbook.xml':
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>` +
      `${each((n, i) => `<sheet name="${xmlText(names[i]!)}" sheetId="${n}" r:id="rId${n}"/>`)}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      `${XML}<Relationships xmlns="${PACKAGE}/relationships">` +
      each(
        (n) =>
          `<Relationship Id="rId${n}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`,
      ) +
      `<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styles.xml(),
  };
  sheets.forEach((xml, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = xml));
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])),
    { level: 6 },
  );
}
