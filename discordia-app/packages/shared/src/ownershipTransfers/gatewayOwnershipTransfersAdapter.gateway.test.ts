import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { createGatewayServersAdapter } from '../servers/gatewayServersAdapter';
import { createGatewayOwnershipTransfersAdapter } from './gatewayOwnershipTransfersAdapter';

const gatewayInput = process.env.DISCORDIA_OWNERSHIP_TEST_GATEWAY_URL;
const stateFile = process.env.DISCORDIA_OWNERSHIP_TEST_STATE_FILE;
const mode = process.env.DISCORDIA_OWNERSHIP_TEST_MODE;
if (!gatewayInput || !stateFile || !mode) {
  throw new Error(
    'Ownership Gateway acceptance requires explicit runtime inputs.',
  );
}
if (!['flow', 'invalid-session', 'unavailable'].includes(mode)) {
  throw new Error('Unknown ownership Gateway acceptance mode.');
}
const gateway = new URL(gatewayInput);
if (
  gateway.protocol !== 'http:' ||
  !['127.0.0.1', 'localhost'].includes(gateway.hostname) ||
  !gateway.port ||
  gateway.pathname !== '/' ||
  gateway.search ||
  gateway.hash ||
  gateway.username ||
  gateway.password
) {
  throw new Error(
    'Ownership acceptance requires a disposable loopback Gateway.',
  );
}

const metadata: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
if (
  !metadata ||
  typeof metadata !== 'object' ||
  !('server_id' in metadata) ||
  !('owner_membership_id' in metadata) ||
  !('memberships' in metadata) ||
  typeof metadata.server_id !== 'string' ||
  typeof metadata.owner_membership_id !== 'string' ||
  !metadata.memberships ||
  typeof metadata.memberships !== 'object' ||
  !('target' in metadata.memberships) ||
  !('third' in metadata.memberships) ||
  typeof metadata.memberships.target !== 'string' ||
  typeof metadata.memberships.third !== 'string'
) {
  throw new Error('Ownership acceptance metadata is incomplete.');
}
const serverId = metadata.server_id;
const originalOwnerMembershipId = metadata.owner_membership_id;
const targetMembershipId = metadata.memberships.target;
const thirdMembershipId = metadata.memberships.third;
const ownershipPath = `/api/v1/servers/${serverId}/ownership-transfers`;
type RequestObservation = {
  method: string;
  path: string;
  status: number | 'dispatched' | 'aborted';
};
const requests: RequestObservation[] = [];
let nextDispatchAt = 0;
let dispatchQueue = Promise.resolve();

async function paceRequest() {
  const slot = dispatchQueue.then(async () => {
    const wait = Math.max(0, nextDispatchAt - Date.now());
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    nextDispatchAt = Date.now() + 750;
  });
  dispatchQueue = slot;
  await slot;
}

const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (url.origin !== gateway.origin) {
    throw new Error('Ownership acceptance attempted a non-Gateway request.');
  }
  const headers = new Headers(init?.headers);
  let reservedHeader = false;
  headers.forEach((_value, key) => {
    if (key.startsWith('x-discordia-')) reservedHeader = true;
  });
  if (reservedHeader) {
    throw new Error('App supplied a reserved trusted identity header.');
  }
  await paceRequest();
  const observation: RequestObservation = {
    method: init?.method ?? 'GET',
    path: url.pathname,
    status: 'dispatched',
  };
  requests.push(observation);
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    if (init?.signal?.aborted) observation.status = 'aborted';
    throw error;
  }
  observation.status = response.status;
  if (
    url.pathname.startsWith(ownershipPath) &&
    [200, 201, 403, 404, 409, 422].includes(response.status)
  ) {
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  return response;
};

const sessions = createGatewaySessionClient({
  apiBaseUrl: gateway.origin,
  refreshTokenDelivery: 'body',
  fetch: publicFetch,
});
const transfers = createGatewayOwnershipTransfersAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
});
const servers = createGatewayServersAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
  getAuthorization: () => {
    const current = getActiveSession();
    return current
      ? {
          accessToken: current.accessToken,
          userId: current.identity.userId,
        }
      : undefined;
  },
});
const signal = () => new AbortController().signal;
let owner: AuthenticatedSession;
let target: AuthenticatedSession;
let third: AuthenticatedSession;

beforeAll(async () => {
  if (mode === 'invalid-session') {
    setActiveSession({
      accessToken: 'not-a-valid-jwt',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2099-01-01T00:15:00Z',
      sessionExpiresAt: '2099-01-08T00:00:00Z',
      identity: {
        userId: '00000000-0000-4000-8000-000000000210',
        sessionId: '00000000-0000-4000-8000-000000000299',
        isStaff: false,
      },
    });
    return;
  }
  const login = (email: string) =>
    sessions.createSession({
      email,
      password: 'ownership-test-only-password',
    });
  owner = await login('transfer-owner@example.test');
  target = await login('transfer-target@example.test');
  third = await login('transfer-third@example.test');
});

afterAll(clearActiveSession);

describe('App ownership adapter through real Gateway, Users and Servers', () => {
  if (mode === 'flow') {
    it('proposes, hides participant-only state, rejects, accepts, and observes the new owner', async () => {
      setActiveSession(owner);
      expect((await servers.open(serverId)).ownerMembershipId).toBe(
        originalOwnerMembershipId,
      );
      const first = await transfers.propose(
        serverId,
        targetMembershipId,
        signal(),
      );
      expect(first).toMatchObject({
        serverId,
        targetMembershipId,
        status: 'pending',
        resolvedAt: null,
      });
      const replay = await transfers.propose(
        serverId,
        targetMembershipId,
        signal(),
      );
      expect(replay).toEqual(first);
      setActiveSession(target);
      expect(await transfers.pending(serverId, signal())).toEqual(first);
      setActiveSession(third);
      expect(await transfers.pending(serverId, signal())).toBeNull();
      setActiveSession(target);
      const rejected = await transfers.resolve(
        serverId,
        first.id,
        'rejected',
        signal(),
      );
      expect(rejected.status).toBe('rejected');
      expect(
        await transfers.resolve(serverId, first.id, 'rejected', signal()),
      ).toEqual(rejected);
      await expect(
        transfers.resolve(serverId, first.id, 'accepted', signal()),
      ).rejects.toMatchObject({ code: 'already_resolved' });
      setActiveSession(owner);
      expect((await servers.open(serverId)).ownerMembershipId).toBe(
        originalOwnerMembershipId,
      );

      const second = await transfers.propose(
        serverId,
        targetMembershipId,
        signal(),
      );
      setActiveSession(third);
      await expect(
        transfers.resolve(serverId, second.id, 'accepted', signal()),
      ).rejects.toMatchObject({ code: 'unavailable' });
      setActiveSession(target);
      const accepted = await transfers.resolve(
        serverId,
        second.id,
        'accepted',
        signal(),
      );
      expect(accepted.status).toBe('accepted');
      expect(
        await transfers.resolve(serverId, second.id, 'accepted', signal()),
      ).toEqual(accepted);
      expect((await servers.open(serverId)).ownerMembershipId).toBe(
        targetMembershipId,
      );
      expect(
        (await servers.list()).servers.find((server) => server.id === serverId)
          ?.ownerMembershipId,
      ).toBe(targetMembershipId);
      setActiveSession(owner);
      await expect(
        transfers.propose(serverId, thirdMembershipId, signal()),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(
        requests.filter(
          (request) =>
            request.method === 'POST' && request.path === ownershipPath,
        ),
      ).toHaveLength(4);
    });
  }

  if (mode === 'invalid-session') {
    it('maps a real Gateway session rejection without leaking identity detail', async () => {
      await expect(transfers.pending(serverId, signal())).rejects.toMatchObject(
        {
          code: 'session_expired',
        },
      );
      expect(requests.at(-1)).toMatchObject({ status: 401 });
    });
  }

  if (mode === 'unavailable') {
    it('maps a real unavailable Servers route to a retryable read failure', async () => {
      setActiveSession(target);
      await expect(transfers.pending(serverId, signal())).rejects.toMatchObject(
        {
          code: 'service_unavailable',
        },
      );
      const observation = requests.at(-1);
      expect(observation).toMatchObject({
        method: 'GET',
        path: `${ownershipPath}/pending`,
      });
      expect(
        observation?.status === 'aborted' ||
          (typeof observation?.status === 'number' &&
            observation.status >= 500),
      ).toBe(true);
    });
  }
});
