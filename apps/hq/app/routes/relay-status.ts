import type { RelayLocationStatus } from '@tably/domain';
import { api } from '../lib/api.server';
import type { Route } from './+types/relay-status';

/** The Relays' sync state, polled by the sidebar Relay card and the header pill. */
export async function loader({ context }: Route.LoaderArgs) {
  const res = await api<{ relays: RelayLocationStatus[] }>(context, '/relays/status');
  return { relays: res.ok ? res.data.relays : [], now: Date.now() };
}
