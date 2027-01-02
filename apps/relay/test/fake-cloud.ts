import { relaySignedText, type RelayOrderCounters, type RelaySnapshot } from '@tably/domain';
import { createHash, createPublicKey, verify } from 'node:crypto';

export const identity = {
  deviceId: '01900000-0000-7000-8000-000000000010',
  name: 'Back office PC',
  orgId: '01900000-0000-7000-8000-000000000001',
  businessId: '01900000-0000-7000-8000-000000000002',
  businessName: "Nonna's Kitchen",
  locationId: '01900000-0000-7000-8000-000000000003',
  locationName: 'Camden High St',
};

const L = identity.locationId;
export const snapshot: RelaySnapshot = {
  location: {
    id: L,
    name: identity.locationName,
    timezone: 'America/New_York',
    dayRolloverHour: 4,
    address: ['1 Camden High St'],
  },
  business: {
    id: identity.businessId,
    name: identity.businessName,
    legalName: null,
    taxId: null,
    currency: 'USD',
  },
  menu: {
    locationId: L,
    businessId: identity.businessId,
    currency: 'USD',
    courseNames: ['Starters', 'Mains', 'Desserts'],
    taxCategories: [],
    stations: [],
    categories: [],
  },
  unavailableItemIds: [],
  revenueAccounts: {},
  tables: [
    {
      id: '01900000-0000-7000-8000-000000000020',
      name: 'T1',
      area: 'Main',
      seats: 2,
      posX: 10,
      posY: 10,
      isActive: true,
    },
  ],
  staff: [
    {
      membershipId: '01900000-0000-7000-8000-000000000030',
      userId: '01900000-0000-7000-8000-000000000031',
      displayName: 'Marco Rossi',
      roleKey: 'server',
      permissions: ['pos:use'],
      pinHash: '$argon2id$fake',
    },
  ],
  devices: [],
};

/** A stand-in for the cloud API's pairing endpoints; `claim()` is the admin entering the code. */
export function fakeCloud(data: RelaySnapshot = snapshot) {
  const state = {
    claimed: false,
    revoked: false,
    publicKey: '',
    codes: 0,
    signedOk: 0,
    snapshotVersion: 'v1',
    snapshotsSent: 0,
    orderCounters: [] as RelayOrderCounters,
    /** Up-sync: the last event applied, and every batch received. */
    lastSeq: 0,
    batches: [] as { seqs: number[]; pending: number }[],
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.pathname === '/api/v1/health') return json({ status: 'ok' });
    if (url.pathname === '/api/v1/relay/pairing-requests') {
      state.publicKey = body.publicKey;
      state.codes += 1;
      return json(
        {
          requestId: '01900000-0000-7000-8000-000000000099',
          code: 'K74Q2M',
          pollSecret: 'secret-'.repeat(4),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
        201,
      );
    }
    if (url.pathname.endsWith('/poll'))
      return json(
        state.claimed
          ? { status: 'paired', credential: 'relay-credential', relay: identity }
          : { status: 'pending', expiresAt: new Date(Date.now() + 600_000).toISOString() },
      );
    if (
      url.pathname === '/api/v1/relay/me' ||
      url.pathname === '/api/v1/relay/snapshot' ||
      url.pathname === '/api/v1/relay/events'
    ) {
      // Check the signature exactly as the API does.
      const headers = new Headers(init?.headers);
      const text = relaySignedText(
        init?.method ?? 'GET',
        url.pathname + url.search, // the API signs req.url, query included
        headers.get('x-relay-timestamp')!,
        createHash('sha256')
          .update(init?.body ? String(init.body) : '')
          .digest('hex'),
      );
      const key = createPublicKey({
        key: Buffer.from(state.publicKey, 'base64'),
        format: 'der',
        type: 'spki',
      });
      // Revoked: only its queued events still come in (plan §8.5).
      const ok =
        (!state.revoked || url.pathname.endsWith('/events')) &&
        headers.get('x-device-token') === 'relay-credential' &&
        verify(
          null,
          Buffer.from(text),
          key,
          Buffer.from(headers.get('x-relay-signature')!, 'base64'),
        );
      if (!ok) return json({ error: { code: 'RELAY_UNAUTHORIZED', message: 'no' } }, 401);
      if (!url.pathname.endsWith('/events')) state.signedOk += 1;
      if (url.pathname.endsWith('/me')) return json(identity);
      if (url.pathname.endsWith('/events')) {
        const seqs = (body.events as { seq: number }[]).map((e) => e.seq);
        state.batches.push({ seqs, pending: body.queue.pending });
        const applied = seqs.filter((s) => s > state.lastSeq);
        state.lastSeq = Math.max(state.lastSeq, ...seqs);
        return json({
          lastSeq: state.lastSeq,
          applied: applied.length,
          skipped: seqs.length - applied.length,
          quarantined: 0,
          held: 0,
          receivedAt: new Date().toISOString(),
        });
      }
      if (url.searchParams.get('since') === state.snapshotVersion)
        return json({
          changed: false,
          version: state.snapshotVersion,
          orderCounters: state.orderCounters,
        });
      state.snapshotsSent += 1;
      return json({
        changed: true,
        version: state.snapshotVersion,
        snapshot: data,
        orderCounters: state.orderCounters,
      });
    }
    return json({ error: { code: 'NOT_FOUND', message: url.pathname } }, 404);
  }) as typeof fetch;
  return { state, fetch: fetchImpl, claim: () => (state.claimed = true) };
}
