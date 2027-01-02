/*
 * ESC/POS, the command language of network receipt and kitchen printers (Epson TM series and the many printers
 * that copy it). Only the commands every such printer knows are used: initialise, bold, double size, align, a
 * one-bit picture (the receipt logo), feed and cut. Text is sent as plain ASCII (accents removed, a few symbols spelled out), because code pages differ
 * between printers and ASCII prints the same everywhere.
 */

const ESC = 0x1b;
const GS = 0x1d;
const DLE = 0x10;
const EOT = 0x04;

/** Ask for the roll paper sensor status (DLE EOT 4); the printer answers one byte. */
export const PAPER_STATUS_REQUEST = Buffer.from([DLE, EOT, 4]);

export type PaperStatus = 'ok' | 'low' | 'out';

/** Read the DLE EOT 4 answer: bits 2-3 set = paper near its end, bits 5-6 set = no paper. */
export function paperStatus(byte: number): PaperStatus {
  if (byte & 0x60) return 'out';
  if (byte & 0x0c) return 'low';
  return 'ok';
}

const SYMBOLS: Record<string, string> = {
  '\u00d7': 'x', // ×
  '\u2212': '-', // − (minus)
  '\u2013': '-',
  '\u2014': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2026': '...',
  '\u00b7': '-', // ·
  '\u20ac': 'EUR',
  '\u00a3': 'GBP',
  '\u00df': 'ss',
  '\u00e6': 'ae',
  '\u00c6': 'AE',
  '\u00f8': 'o',
  '\u00d8': 'O',
};

/** Plain printable ASCII: accents dropped (Chloé → Chloe), known symbols spelled out, anything else "?". */
export function ascii(text: string): string {
  return [...text.normalize('NFKD')]
    .map((c) => SYMBOLS[c] ?? c)
    .join('')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\t\n\r]/g, ' ')
    .replace(/[^\x20-\x7e]/g, '?');
}

/** Break text into lines of at most `width` characters, at spaces where it can. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of ascii(text).split(' ')) {
    for (let w = word; w.length > 0;) {
      const room = line ? width - line.length - 1 : width;
      if (w.length <= room) {
        line = line ? `${line} ${w}` : w;
        w = '';
      } else if (!line) {
        out.push(w.slice(0, width));
        w = w.slice(width);
      } else {
        out.push(line);
        line = '';
      }
    }
  }
  if (line || out.length === 0) out.push(line);
  return out;
}

/** A print job being written: text lines and formatting, then `bytes()`. */
export class EscPos {
  private readonly parts: Buffer[] = [Buffer.from([ESC, 0x40])]; // ESC @: initialise
  private wide = false;

  constructor(readonly columns: number) {}

  /** Characters per line at the current size (double size halves it). */
  get width(): number {
    return this.wide ? Math.floor(this.columns / 2) : this.columns;
  }

  private raw(...bytes: number[]): this {
    this.parts.push(Buffer.from(bytes));
    return this;
  }

  bold(on: boolean): this {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }

  /** Double width and height (titles, the table on a kitchen ticket). */
  large(on: boolean): this {
    this.wide = on;
    return this.raw(GS, 0x21, on ? 0x11 : 0x00);
  }

  align(to: 'left' | 'center' | 'right'): this {
    return this.raw(ESC, 0x61, to === 'left' ? 0 : to === 'center' ? 1 : 2);
  }

  /** One or more lines of text, wrapped to the width. */
  text(value: string): this {
    for (const line of wrap(value, this.width)) this.parts.push(Buffer.from(`${line}\n`, 'ascii'));
    return this;
  }

  /** `left` and `right` on one line, `right` flush right (an amount); `left` wraps if it must. */
  row(left: string, right: string, indent = 0): this {
    const r = ascii(right);
    const room = Math.max(1, this.width - r.length - 1 - indent);
    const lines = wrap(left, room);
    const pad = ' '.repeat(indent);
    lines.forEach((l, i) => {
      if (i < lines.length - 1) {
        this.parts.push(Buffer.from(`${pad}${l}\n`, 'ascii'));
        return;
      }
      const gap = this.width - indent - l.length - r.length;
      this.parts.push(Buffer.from(`${pad}${l}${' '.repeat(Math.max(1, gap))}${r}\n`, 'ascii'));
    });
    return this;
  }

  /** A dashed line across the paper. */
  rule(char = '-'): this {
    this.parts.push(Buffer.from(`${char.repeat(this.width)}\n`, 'ascii'));
    return this;
  }

  /** A black and white picture (GS v 0), each row in whole bytes, where `align` puts it. */
  image(picture: { width: number; height: number; data: Buffer }): this {
    const row = Math.ceil(picture.width / 8);
    // Half a picture would make the printer read the text after it as dots.
    if (picture.data.length !== row * picture.height) return this;
    this.raw(GS, 0x76, 0x30, 0, row & 255, row >> 8, picture.height & 255, picture.height >> 8);
    this.parts.push(picture.data);
    return this;
  }

  feed(lines = 1): this {
    return this.raw(ESC, 0x64, lines);
  }

  /** Feed past the cutter and cut, leaving a small hinge (GS V 66). */
  cut(): this {
    return this.raw(GS, 0x56, 66, 3);
  }

  bytes(): Buffer {
    return Buffer.concat(this.parts);
  }
}
