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

/** The address tablets use, e.g. http://192.168.1.20:4100. */
export const relayUrl = (lanAddresses: readonly string[], port: number) =>
  `http://${lanAddresses[0] ?? 'localhost'}:${port}`;
