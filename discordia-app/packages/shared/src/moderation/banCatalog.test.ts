import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayModerationAdapter } from './gatewayModerationAdapter';
import {
  ModerationError,
  type ServerBanPage,
  type ServerBan,
} from './moderation';
import { useServerModeration } from './useServerModeration';
import {
  adapterFixture,
  banResult,
  deferred,
  serverId,
  session,
  userId,
  wireBan,
} from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});
const signal = () => new AbortController().signal;
const revoked = () => ({
  ...banResult(),
  revokedAt: '2026-10-12T00:00:00Z',
  revokedBy: userId,
});
const wireRevoked = () => ({
  ...wireBan(),
  revoked_at: '2026-10-12T00:00:00Z',
  revoked_by_user_id: userId,
});
const wirePage = () => ({
  server_id: serverId,
  bans: [wireBan()],
  next_cursor: null,
});
function setup(adapter = adapterFixture(), visible = true) {
  const navigation = vi.fn();
  const view = renderHook(
    ({ id, enabled, shown }) =>
      useServerModeration(id, adapter, enabled, navigation, shown),
    { initialProps: { id: serverId, enabled: true, shown: visible } },
  );
  return { ...view, adapter, navigation };
}
async function ready(result: ReturnType<typeof setup>['result']) {
  await waitFor(() =>
    expect(result.current.bans.loaded && !result.current.bans.loading).toBe(
      true,
    ),
  );
}

describe('active ban Gateway contracts', () => {
  it('uses a protected bounded no-store page and preserves the cursor', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ ...wirePage(), next_cursor: banResult().id }),
      );
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    const page = await client.listBans(serverId, null, signal());
    expect(page.nextCursor).toBe(banResult().id);
    expect(fetcher.mock.calls[0]).toEqual([
      `https://gateway.test/api/v1/servers/${serverId}/bans?limit=50`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: expect.objectContaining({
          Authorization: 'Bearer moderation-test-access',
        }),
      }),
    ]);
    await client.listBans(serverId, page.nextCursor, signal());
    expect(fetcher.mock.calls[1][0]).toContain(`&cursor=${banResult().id}`);
  });
  it.each([
    { server_id: userId },
    { next_cursor: 'invalid' },
    { bans: [wireBan(), wireBan()] },
    { bans: [wireRevoked()] },
    { bans: [], next_cursor: banResult().id },
    { bans: [{ ...wireBan(), revoked_by_user_id: userId }] },
    { bans: Array(51).fill(wireBan()) },
  ])('rejects malformed or non-active pages %j', async (override) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...wirePage(), ...override }));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      client.listBans(serverId, null, signal()),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });
  it('accepts an empty page and an idempotent revocation by another moderator', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...wirePage(), bans: [] }))
      .mockResolvedValueOnce(Response.json(wireRevoked()));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    expect((await client.listBans(serverId, null, signal())).bans).toEqual([]);
    expect(
      (await client.revokeBan(serverId, banResult().id, signal())).revokedBy,
    ).toBe(userId);
    const [url, input] = fetcher.mock.calls[1];
    expect(url).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/bans/${banResult().id}`,
    );
    expect(input?.method).toBe('DELETE');
    expect(input?.body).toBeUndefined();
  });
  it.each([
    {},
    wireBan(),
    { ...wireRevoked(), id: userId },
    { ...wireRevoked(), server_id: userId },
  ])('keeps malformed DELETE success uncertain %j', async (response) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(response));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      client.revokeBan(serverId, banResult().id, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [409, 'uncertain'],
    [422, 'invalid_input'],
    [500, 'uncertain'],
    [504, 'uncertain'],
  ] as const)('maps DELETE %i safely', async (status, code) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: 'private' }, { status }));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      client.revokeBan(serverId, banResult().id, signal()),
    ).rejects.toMatchObject({ code });
  });
  it('does not replay a timed-out DELETE even when fetch ignores cancellation', async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => new Promise(() => {}));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    const pending = expect(
      client.revokeBan(serverId, banResult().id, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('shared ban catalog and revocation lifecycle', () => {
  it('starts catalog reads only when shown, including reopening', async () => {
    const { result, adapter, rerender } = setup(adapterFixture(), false);
    expect(adapter.listBans).not.toHaveBeenCalled();
    rerender({ id: serverId, enabled: true, shown: true });
    await ready(result);
    expect(adapter.listBans).toHaveBeenCalledTimes(1);
    rerender({ id: serverId, enabled: true, shown: false });
    rerender({ id: serverId, enabled: true, shown: true });
    await waitFor(() => expect(adapter.listBans).toHaveBeenCalledTimes(2));
  });
  it('keeps UUID-only rows revocable and retries names without reading bans', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    const { result } = setup(adapter);
    await ready(result);
    expect(result.current.bans.namesError).toBe(true);
    act(() => result.current.revoke.select(result.current.bans.bans[0]));
    expect(result.current.revoke.selected?.userId).toBe(userId);
    vi.mocked(adapter.names).mockResolvedValue(new Map([[userId, 'Alex']]));
    await act(() => result.current.bans.retryNames());
    expect(result.current.bans.bans[0].displayName).toBe('Alex');
    expect(adapter.listBans).toHaveBeenCalledTimes(1);
  });
  it('invalidates duplicate continuation rows without treating access_version as a catalog revision', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listBans).mockResolvedValue({
      serverId,
      bans: [banResult()],
      nextCursor: banResult().id,
    });
    const { result } = setup(adapter);
    await ready(result);
    act(() => result.current.bans.loadMore());
    await waitFor(() =>
      expect(result.current.bans.error?.code).toBe('invalid_cursor'),
    );
    expect(result.current.bans.bans).toEqual([]);
  });
  it('appends later bans and rejects a cursor cycle', async () => {
    const adapter = adapterFixture();
    const second = { ...banResult(), id: userId, userId: serverId };
    vi.mocked(adapter.listBans)
      .mockResolvedValueOnce({
        serverId,
        bans: [banResult()],
        nextCursor: banResult().id,
      })
      .mockResolvedValueOnce({ serverId, bans: [second], nextCursor: userId })
      .mockResolvedValueOnce({
        serverId,
        bans: [],
        nextCursor: banResult().id,
      });
    const { result } = setup(adapter);
    await ready(result);
    act(() => result.current.bans.loadMore());
    await waitFor(() => expect(result.current.bans.bans).toHaveLength(2));
    await waitFor(() => expect(result.current.bans.loading).toBe(false));
    act(() => result.current.bans.loadMore());
    await waitFor(() =>
      expect(result.current.bans.error?.code).toBe('invalid_cursor'),
    );
  });
  it('retains stale rows after a transient error and clears them on permission loss', async () => {
    const { result, adapter } = setup();
    await ready(result);
    vi.mocked(adapter.listBans)
      .mockRejectedValueOnce(new ModerationError('service_unavailable'))
      .mockRejectedValueOnce(new ModerationError('forbidden'));
    await act(() => result.current.bans.refresh());
    expect(result.current.bans.stale).toBe(true);
    expect(result.current.bans.bans).toHaveLength(1);
    act(() => result.current.revoke.select(result.current.bans.bans[0]));
    await act(() => result.current.bans.refresh());
    expect(result.current.bans.bans).toEqual([]);
    expect(result.current.revoke.selected).toBeNull();
    expect(result.current.available).toBe(false);
  });
  it('shares one gate between banning and revocation and releases it after success', async () => {
    const { result, adapter } = setup();
    await ready(result);
    const pending = deferred<ServerBan>();
    vi.mocked(adapter.revokeBan).mockReturnValue(pending.promise);
    act(() => {
      result.current.revoke.select(result.current.bans.bans[0]);
      result.current.ban.select({
        membershipId: userId,
        userId,
        displayName: 'Alex',
        currentMute: null,
      });
    });
    expect(result.current.ban.selected).toBeNull();
    act(() => {
      void result.current.revoke.submit();
      void result.current.ban.submit();
    });
    expect(adapter.revokeBan).toHaveBeenCalledTimes(1);
    expect(adapter.ban).not.toHaveBeenCalled();
    await act(async () => pending.resolve(revoked()));
    act(() =>
      result.current.ban.select({
        membershipId: userId,
        userId,
        displayName: 'Alex',
        currentMute: null,
      }),
    );
    await act(() => result.current.ban.submit());
    expect(adapter.ban).toHaveBeenCalledTimes(1);
  });
  it('serializes submissions and keeps confirmed success if the subsequent read fails', async () => {
    const { result, adapter } = setup();
    await ready(result);
    const pending = deferred<ServerBan>();
    vi.mocked(adapter.revokeBan).mockReturnValue(pending.promise);
    vi.mocked(adapter.listBans).mockRejectedValue(
      new ModerationError('service_unavailable'),
    );
    act(() => result.current.revoke.select(result.current.bans.bans[0]));
    act(() => {
      void result.current.revoke.submit();
      void result.current.revoke.submit();
    });
    expect(adapter.revokeBan).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(revoked()));
    expect(result.current.revoke.notice).toContain('Baneo revocado');
    expect(result.current.bans.bans).toEqual([]);
    expect(result.current.revoke.uncertain).toBe(false);
  });
  it('freezes uncertainty across close/reopen, an empty read, and token renewal; retry targets the old retained ID', async () => {
    const { result, adapter, rerender } = setup();
    await ready(result);
    vi.mocked(adapter.revokeBan)
      .mockRejectedValueOnce(new ModerationError('uncertain'))
      .mockResolvedValueOnce(revoked());
    act(() => result.current.revoke.select(result.current.bans.bans[0]));
    await act(() => result.current.revoke.submit());
    vi.mocked(adapter.listBans).mockResolvedValue({
      serverId,
      bans: [],
      nextCursor: null,
    });
    rerender({ id: serverId, enabled: true, shown: false });
    rerender({ id: serverId, enabled: true, shown: true });
    await act(() => result.current.bans.refresh());
    act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
    act(() => {
      result.current.revoke.cancel();
      result.current.revoke.select({ ...banResult(), id: userId });
    });
    expect(result.current.revoke.uncertain).toBe(true);
    expect(result.current.revoke.selected?.id).toBe(banResult().id);
    await act(() => result.current.revoke.submit());
    expect(
      vi.mocked(adapter.revokeBan).mock.calls.map((call) => call[1]),
    ).toEqual([banResult().id, banResult().id]);
  });
  it('rejects a successful response with altered creation audit as uncertain', async () => {
    const { result, adapter } = setup();
    await ready(result);
    vi.mocked(adapter.revokeBan).mockResolvedValue({
      ...revoked(),
      reason: 'altered',
    });
    act(() => result.current.revoke.select(result.current.bans.bans[0]));
    await act(() => result.current.revoke.submit());
    expect(result.current.revoke.uncertain).toBe(true);
    expect(result.current.revoke.notice).toBe('');
  });
  it('ignores a late revocation after switching logins', async () => {
    const { result, adapter } = setup();
    await ready(result);
    const pending = deferred<ServerBan>();
    vi.mocked(adapter.revokeBan).mockReturnValue(pending.promise);
    act(() => result.current.revoke.select(result.current.bans.bans[0]));
    act(() => {
      void result.current.revoke.submit();
    });
    const oldSignal = vi.mocked(adapter.revokeBan).mock.calls[0][2];
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: userId },
      }),
    );
    await act(async () => pending.resolve(revoked()));
    expect(oldSignal.aborted).toBe(true);
    expect(result.current.revoke.notice).toBe('');
    expect(result.current.revoke.selected).toBeNull();
  });
  it('aborts and ignores an old catalog observation after scope replacement', async () => {
    const adapter = adapterFixture();
    const pending = deferred<ServerBanPage>();
    vi.mocked(adapter.listBans).mockReturnValueOnce(pending.promise);
    const { result, rerender } = setup(adapter);
    const oldSignal = vi.mocked(adapter.listBans).mock.calls[0][2];
    rerender({ id: userId, enabled: true, shown: true });
    await act(async () =>
      pending.resolve({ serverId, bans: [], nextCursor: null }),
    );
    await ready(result);
    expect(oldSignal.aborted).toBe(true);
    expect(result.current.bans.bans).toHaveLength(1);
  });
});
