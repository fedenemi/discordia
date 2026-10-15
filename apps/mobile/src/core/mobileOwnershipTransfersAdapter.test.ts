import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  ownerSession,
  serverId,
  targetMembershipId,
  wireTransfer,
} from '../../../../packages/shared/src/ownershipTransfers/testFixtures';

vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));

afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Mobile ownership transfer adapter', () => {
  it('uses the public Gateway origin and the current in-memory access token', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(wireTransfer(), {
        status: 201,
        headers: { 'Cache-Control': 'no-store' },
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    setActiveSession(ownerSession);
    const { mobileOwnershipTransfersAdapter } =
      await import('./mobileOwnershipTransfersAdapter');
    await mobileOwnershipTransfersAdapter.propose(
      serverId,
      targetMembershipId,
      new AbortController().signal,
    );
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.example.test/api/v1/servers/${serverId}/ownership-transfers`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Bearer ${ownerSession.accessToken}`,
        }),
      }),
    );
  });
});
