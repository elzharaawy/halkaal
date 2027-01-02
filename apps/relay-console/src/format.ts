/** "RLY-19C0": a short id for the Relay, from the end of its device id. */
export const relayShortId = (deviceId: string) => `RLY-${deviceId.slice(-4).toUpperCase()}`;

/** "up 6 days", "up 3 h", "up 12 min". */
export function uptime(seconds: number): string {
  if (seconds >= 2 * 86_400) return `up ${Math.floor(seconds / 86_400)} days`;
  if (seconds >= 3_600) return `up ${Math.floor(seconds / 3_600)} h`;
  return `up ${Math.max(1, Math.floor(seconds / 60))} min`;
}

/** "8:42" until a time, never below 0:00. */
export function countdown(until: string, now: number): string {
  const s = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "0.8 KB", "182 KB", "1.4 MB" (the design's sizes). */
export function size(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const kb = bytes / 1024;
  return kb >= 100
    ? `${Math.round(kb)} KB`
    : `${Math.max(0.1, Math.round(kb * 10) / 10).toFixed(1)} KB`;
}

/** "45s", "12m", "2h 04m", "3 days": how long ago, for "Oldest 2h 04m". */
export function age(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 2 * 86_400)
    return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  return `${Math.floor(s / 86_400)} days`;
}

/** "12:07" in the venue PC's time. */
export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "every 30s", "every 4 min" (the wait before the next try). */
export function every(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 120 ? `every ${s}s` : `every ${Math.round(s / 60)} min`;
}

/** "3 min 05 s", "1 h 12 min": how far the clock is off (sign ignored). */
export function offset(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s >= 3600)
    return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;
  if (s >= 60) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${s} s`;
}

/** "12:07 PM" today, "Dec 23, 12:07 PM" before; in the venue PC's time. */
export function dateTime(iso: string, seconds = false, now = new Date()): string {
  const at = new Date(iso);
  return at.toLocaleString('en-US', {
    ...(at.toDateString() === now.toDateString() ? {} : { month: 'short', day: 'numeric' }),
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  });
}
