import { strFromU8, unzlibSync } from 'fflate';

// For tests: what a PDF says.

/** Every page's content, and the glyph → character maps of its fonts, enough to read the text back. */
export function pdfText(body: Uint8Array): { pages: string[]; images: number } {
  const raw = Buffer.from(body).toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n/g)].map((m) => {
    const start = m.index + m[0].length;
    const bytes = body.subarray(start, raw.indexOf('endstream', start));
    try {
      return strFromU8(unzlibSync(bytes), true);
    } catch {
      return '';
    }
  });
  // One font's text is enough to tell what is on the page: both maps are tried.
  const maps = streams
    .filter((s) => s.includes('beginbfrange') || s.includes('beginbfchar'))
    .map((s) => {
      const map = new Map<string, string>();
      for (const m of s.matchAll(/<([0-9a-f]{4})> <([0-9a-f]{4})> \[(.*?)\]/gis)) {
        let n = parseInt(m[1]!, 16);
        for (const c of m[3]!.matchAll(/<([0-9a-f]+)>/gi))
          map.set(
            (n++).toString(16).padStart(4, '0'),
            Buffer.from(c[1]!, 'hex').swap16().toString('utf16le'),
          );
      }
      return map;
    });
  const pages = streams
    .filter((s) => /\bTJ\b/.test(s))
    .map((s) =>
      maps
        .map((map) =>
          [...s.matchAll(/\[(.*?)\] TJ/gs)]
            .map((line) =>
              [...line[1]!.matchAll(/<([0-9a-f]+)>/gi)]
                .flatMap((h) => h[1]!.match(/.{4}/g) ?? [])
                .map((g) => map.get(g.toLowerCase()) ?? '')
                .join(''),
            )
            .join('\n'),
        )
        .join('\n'),
    );
  return { pages, images: (raw.match(/\/Subtype \/Image/g) ?? []).length };
}
