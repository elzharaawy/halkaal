/** "16:52" at the venue; on the tablet's own clock when its server does not say where the venue is. */
export const clock = (now: number, timeZone: string | undefined): string =>
  new Date(now).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  });
