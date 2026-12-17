/** "12.5" or "12.50" (pounds) to integer pence, or null when it is not a valid amount. */
export function parsePounds(input: string, { allowNegative = false } = {}): number | null {
  const m = /^(-)?(\d{1,7})(?:\.(\d{1,2}))?$/.exec(input.trim().replace(/^£/, ''));
  if (!m || (m[1] && !allowNegative)) return null;
  const pence = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -pence : pence;
}

/** Pence to a plain "12.50" for form fields. */
export const toPounds = (minor: number) => (minor / 100).toFixed(2);

/** Pence to "£12.50" (or "-£1.00"). */
export function formatGbp(minor: number): string {
  const abs = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}£${(abs / 100).toFixed(2)}`;
}
