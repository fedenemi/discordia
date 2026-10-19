import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayOwnershipTransfersAdapter } from './gatewayOwnershipTransfersAdapter';
import {
  ownerSession,
  serverId,
  targetMembershipId,
  transfer,
  transferId,
  wireTransfer,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const signal = () => new AbortController().signal;
const client = () =>
  createGatewayOwnershipTransfersAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });

beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(ownerSession);
});

afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

describe('ownership transfer Gateway boundary', () => {
  it.each([201, 200])(
    'proposes one membership through Gateway and accepts status %i',
    async (status) => {
      fetcher.mockResolvedValue(
        Response.json(wireTransfer(), {
          status,
          headers: { 'Cache-Control': 'no-store' },
        }),
      );
      await expect(
        client().propose(serverId, targetMembershipId, signal()),
      ).resolves.toEqual(transfer());
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(
        `https://gateway.test/api/v1/servers/${serverId}/ownership-transfers`,
        expect.objectContaining({
          method: 'POST',
          cache: 'no-store',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${ownerSession.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            target_membership_id: targetMembershipId,
          }),
        }),
      );
    },
  );

  it('treats a pending 404 as an empty participant-visible state', async () => {
    fetcher.mockResolvedValue(Response.json({}, { status: 404 }));
    await expect(client().pending(serverId, signal())).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${serverId}/ownership-transfers/pending`,
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
  });

  it.each(['accepted', 'rejected'] as const)(
    'resolves one transfer as %s and accepts an idempotent replay',
    async (decision) => {
      const response = transfer(decision);
      fetcher.mockImplementation(async () =>
        Response.json(wireTransfer(decision), {
          headers: { 'Cache-Control': 'no-store' },
        }),
      );
      await expect(
        client().resolve(serverId, transferId, decision, signal()),
      ).resolves.toEqual(response);
      await expect(
        client().resolve(serverId, transferId, decision, signal()),
      ).resolves.toEqual(response);
      expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({
        decision,
      });
    },
  );

  it.each([
    ['POST', 401, {}, 'session_expired'],
    ['POST', 403, {}, 'forbidden'],
    ['POST', 404, {}, 'unavailable'],
    ['POST', 409, {}, 'pending_conflict'],
    ['POST', 422, {}, 'invalid_input'],
    [
      'PUT',
      409,
      { detail: 'Ownership transfer already resolved' },
      'already_resolved',
    ],
    [
      'PUT',
      409,
      { detail: 'Ownership transfer no longer actionable' },
      'not_actionable',
    ],
  ] as const)(
    'maps %s status %i to %s without exposing upstream detail',
    async (method, status, body, code) => {
      fetcher.mockResolvedValue(
        Response.json({ ...body, traceback: 'private' }, { status }),
      );
      const operation =
        method === 'POST'
          ? client().propose(serverId, targetMembershipId, signal())
          : client().resolve(serverId, transferId, 'accepted', signal());
      await expect(operation).rejects.toMatchObject({ code });
      await expect(operation).rejects.not.toThrow('private');
    },
  );

  it('maps a response after the target left to a non-actionable decision', async () => {
    fetcher.mockResolvedValue(
      Response.json(
        { detail: 'Ownership transfer no longer actionable' },
        { status: 409 },
      ),
    );
    await expect(
      client().resolve(serverId, transferId, 'accepted', signal()),
    ).rejects.toMatchObject({ code: 'not_actionable' });
  });

  it('never retries a mutation whose network result or success body is uncertain', async () => {
    fetcher
      .mockRejectedValueOnce(new Error('private network detail'))
      .mockResolvedValueOnce(Response.json({}));
    await expect(
      client().propose(serverId, targetMembershipId, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(
      client().resolve(serverId, transferId, 'accepted', signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('bounds an ignored mutation and still dispatches it only once', async () => {
    vi.useFakeTimers();
    fetcher.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    const pending = client().resolve(
      serverId,
      transferId,
      'accepted',
      signal(),
    );
    const assertion = expect(pending).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('treats a malformed pending read as unavailable, not as absence', async () => {
    fetcher.mockResolvedValue(Response.json({}));
    await expect(client().pending(serverId, signal())).rejects.toMatchObject({
      code: 'service_unavailable',
    });
  });

  it('requires the current logical session for every operation', async () => {
    clearActiveSession();
    await expect(client().pending(serverId, signal())).rejects.toMatchObject({
      code: 'session_expired',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
