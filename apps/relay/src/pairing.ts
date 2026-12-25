import {
  type RelayIdentity,
  type RelayPairingState,
  type RelayNetwork,
  type RelayPairingCreated,
  type RelayPairingPoll,
} from '@tably/domain';
import type { FastifyBaseLogger } from 'fastify';
import { networkInterfaces } from 'node:os';
import { CloudError, savePairing, type CloudClient, type RelayKeys } from './cloud';
import type { RelayDb } from './db';

export type PairingState = RelayPairingState;

// Network cards of virtual machines, containers and VPNs: tablets cannot reach the Relay there.
const VIRTUAL =
  /virtualbox|vethernet|hyper-v|wsl|docker|vmnet|vmware|tailscale|zerotier|utun|br-|veth/i;
// Names can be generic ("Ethernet 2"), so also the MAC prefixes of VirtualBox, VMware, Hyper-V, Docker.
const VIRTUAL_MAC = /^(08:00:27|0a:00:27|00:05:69|00:0c:29|00:1c:14|00:50:56|00:15:5d|02:42)/i;

/**
 * IPv4 addresses of this machine on the local network (what tablets connect to), real network cards
 * first. `preferred` (RELAY_LAN_ADDRESS) goes first when set.
 */
export function lanAddresses(preferred?: string): string[] {
  const found = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((i) => i.family === 'IPv4' && !i.internal)
      .map((i) => ({ address: i.address, virtual: VIRTUAL.test(name) || VIRTUAL_MAC.test(i.mac) })),
  );
  const ordered = [...found.filter((f) => !f.virtual), ...found.filter((f) => f.virtual)].map(
    (f) => f.address,
  );
  return [...new Set([...(preferred ? [preferred] : []), ...ordered])].slice(0, 8);
}

/**
 * Pairing (design hq-relay-pairing): ask the cloud for a code, show it, and poll until an admin enters it
 * in HQ; then keep the credential. A code that expires is replaced by a new one.
 */
export class PairingWorker {
  state: PairingState = { status: 'waiting', error: 'Starting' };
  private request: RelayPairingCreated | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;

  constructor(
    private readonly opts: {
      db: RelayDb;
      cloud: CloudClient;
      keys: RelayKeys;
      version: string;
      log: Pick<FastifyBaseLogger, 'info' | 'warn'>;
      pollMs?: number;
      lanAddress?: string | undefined;
      onPaired: (identity: RelayIdentity) => void;
    },
  ) {}

  start(): void {
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async loop(): Promise<void> {
    await this.tick();
    if (!this.stopped && this.state.status !== 'paired')
      this.timer = setTimeout(() => void this.loop(), this.opts.pollMs ?? 3000);
  }

  private async network(): Promise<RelayNetwork> {
    const started = Date.now();
    const latencyMs = await this.opts.cloud.request('GET', '/health').then(
      () => Date.now() - started,
      () => null,
    );
    return { lanAddresses: lanAddresses(this.opts.lanAddress), latencyMs };
  }

  /** One step: get a code if there is none (or it expired), else poll it. */
  async tick(): Promise<PairingState> {
    try {
      if (!this.request || Date.parse(this.request.expiresAt) <= Date.now()) {
        this.request = await this.opts.cloud.request<RelayPairingCreated>(
          'POST',
          '/relay/pairing-requests',
          {
            body: {
              publicKey: this.opts.keys.publicKey,
              version: this.opts.version,
              network: await this.network(),
            },
          },
        );
        this.state = {
          status: 'unpaired',
          code: this.request.code,
          expiresAt: this.request.expiresAt,
        };
        this.opts.log.info(
          { code: this.request.code, expiresAt: this.request.expiresAt },
          `Pair this Relay in HQ (Devices > Pair a Relay) with the code ${this.request.code}`,
        );
        return this.state;
      }
      const result = await this.opts.cloud.request<RelayPairingPoll>(
        'POST',
        `/relay/pairing-requests/${this.request.requestId}/poll`,
        { body: { pollSecret: this.request.pollSecret } },
      );
      if (result.status === 'paired') {
        await savePairing(this.opts.db, { credential: result.credential, identity: result.relay });
        this.state = { status: 'paired', identity: result.relay };
        this.request = null;
        this.opts.log.info(
          { location: result.relay.locationName },
          `Relay paired with ${result.relay.locationName}`,
        );
        this.opts.onPaired(result.relay);
      } else if (result.status === 'expired') {
        this.request = null;
      }
      return this.state;
    } catch (err) {
      // A request the cloud forgot (404) starts over with a new code.
      if (err instanceof CloudError && err.status === 404) this.request = null;
      const message = err instanceof Error ? err.message : String(err);
      if (this.state.status !== 'unpaired' || !this.request)
        this.state = { status: 'waiting', error: message };
      return this.state;
    }
  }
}
