/** Seconds as hours with at most two decimals: "8", "7.5". */
export const hoursText = (seconds: number): string => String(Math.round(seconds / 36) / 100);

/** Hours as typed ("8", "7.5", "7,5") in seconds, whole minutes; null when they are not a number of hours above 0. */
export function secondsOf(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  const seconds = Math.round(Number(t) * 60) * 60;
  return seconds > 0 ? seconds : null;
}
