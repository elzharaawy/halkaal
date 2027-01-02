import type { Device } from '@tably/domain';

/** A revoked device its Relay has not refused yet: until when it works. Null: it has stopped, or it is in use. */
export function stillWorks(device: Device): string | null {
  if (!device.revokedAt) return null;
  switch (device.stops) {
    case 'soon':
      return 'Stops within a minute';
    case 'offline':
      return 'Keeps working until the Relay is back online';
    case 'update':
      return 'May keep working: the Relay needs an update';
    default:
      return null;
  }
}

/** What is asked before a device is revoked: when it stops, and that nothing it saved is lost. */
export function revokeQuestion(device: Device): string {
  const relay = `The Relay at ${device.locationName}`;
  const saved = 'Orders it has saved stay on the Relay.';
  const then = {
    now: 'It will be signed out immediately.',
    soon: `It will be signed out within a minute. ${saved}`,
    offline: `${relay} is offline: this device keeps working until the Relay is back online. ${saved}`,
    update: `${relay} needs an update for this: until then a device that was paired on the Relay keeps working. ${saved}`,
  };
  return `Revoke ${device.name}? ${then[device.stops]}`;
}
