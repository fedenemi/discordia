import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
} from './hooks';
import {
  InvitationError,
  type CreatedInvitation,
  type Invitation,
  type InvitationPage,
  type InvitationsAdapter,
} from './invitations';

const row: Invitation = {
  id: 'invitation-1',
  serverId: 'server-1',
  createdByUserId: 'user-1',
  createdAt: '2026-09-22T16:00:00Z',
  expiresAt: null,
  maxUses: null,
  useCount: 0,
  revokedAt: null,
};
const created: CreatedInvitation = {
  invitation: row,
  inviteUrl: 'https://example.test/invite#token=test-fixture',
};
function adapter(): InvitationsAdapter {
  return {
    list: vi.fn(async () => ({ invitations: [row], nextCursor: null })),
    create: vi.fn(async () => created),
    revoke: vi.fn(async () => undefined),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
afterEach(cleanup);

describe('invitation management state', () => {
  it('loads bounded pages on demand, deduplicates overlap, and resets on refresh', async () => {
    const api = adapter();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ invitations: [row], nextCursor: row.id })
      .mockResolvedValueOnce({
        invitations: [row, { ...row, id: 'invitation-2' }],
        nextCursor: null,
      });
    const { result } = renderHook(() => useInvitationList('server-1', api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(api.list).toHaveBeenCalledTimes(1);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.invitations).toHaveLength(2));
    expect(api.list).toHaveBeenLastCalledWith(
      'server-1',
      row.id,
      expect.any(AbortSignal),
    );
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.invitations).toHaveLength(1));
    act(() => result.current.remove(row.id));
    expect(result.current.invitations).toHaveLength(0);
  });
  it('preserves loaded rows after a transient failure but clears them when authority is lost', async () => {
    const api = adapter();
    const { result } = renderHook(() => useInvitationList('server-1', api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    vi.mocked(api.list).mockRejectedValueOnce(new Error('secret'));
    act(() => result.current.refresh());
    await waitFor(() =>
      expect(result.current.error?.code).toBe('network_error'),
    );
    expect(result.current.invitations).toHaveLength(1);
    vi.mocked(api.list).mockRejectedValueOnce(
      new InvitationError('unavailable'),
    );
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.invitations).toHaveLength(0));
    expect(result.current.error?.code).toBe('unavailable');
  });
  it('refreshes the first page when a role change invalidates a pagination cursor', async () => {
    const api = adapter();
    const formerAdminRow = {
      ...row,
      id: 'other-invitation',
      createdByUserId: 'other-user',
    };
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        invitations: [formerAdminRow],
        nextCursor: formerAdminRow.id,
      })
      .mockRejectedValueOnce(new InvitationError('unavailable'))
      .mockResolvedValueOnce({ invitations: [row], nextCursor: null });
    const { result } = renderHook(() => useInvitationList('server-1', api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.invitations).toEqual([row]));
    expect(result.current.error).toBeUndefined();
    expect(api.list).toHaveBeenNthCalledWith(
      3,
      'server-1',
      null,
      expect.any(AbortSignal),
    );
  });
  it('ignores a superseded read and cancels it on replacement', async () => {
    const api = adapter();
    const late = deferred<InvitationPage>();
    vi.mocked(api.list).mockReturnValueOnce(late.promise);
    const { result } = renderHook(() => useInvitationList('server-1', api));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(vi.mocked(api.list).mock.calls[0][2].aborted).toBe(true);
    await act(async () => late.resolve({ invitations: [], nextCursor: null }));
    expect(result.current.invitations).toHaveLength(1);
  });
  it('retains form inputs, prevents double submission, and explicitly forgets a created link', async () => {
    const api = adapter();
    const late = deferred<CreatedInvitation>();
    const changed = vi.fn();
    vi.mocked(api.create).mockReturnValue(late.promise);
    const { result } = renderHook(() =>
      useCreateInvitation('server-1', api, changed),
    );
    act(() => {
      result.current.setMaxUses('4');
      result.current.setExpiry('1h');
    });
    act(() => {
      void result.current.submit();
      void result.current.submit();
    });
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);
    await act(async () => late.resolve(created));
    expect(result.current.created).toEqual(created);
    expect(changed).toHaveBeenCalledOnce();
    await act(async () => result.current.submit());
    expect(api.create).toHaveBeenCalledTimes(1);
    act(() => result.current.forgetLink());
    expect(result.current.created).toBeUndefined();
    expect(result.current.expiry).toBe('1h');
    expect(result.current.maxUses).toBe('4');
  });
  it('requires acknowledgement before an explicit retry of an uncertain creation', async () => {
    const api = adapter();
    vi.mocked(api.create).mockRejectedValueOnce(
      new InvitationError('creation_uncertain'),
    );
    const { result } = renderHook(() =>
      useCreateInvitation('server-1', api, vi.fn()),
    );
    await act(async () => result.current.submit());
    await act(async () => result.current.submit());
    expect(api.create).toHaveBeenCalledTimes(1);
    act(() => result.current.setAcknowledged(true));
    await act(async () => result.current.submit());
    expect(result.current.created).toEqual(created);
    expect(result.current.acknowledged).toBe(false);
  });
  it('does not send locally invalid input', async () => {
    const api = adapter();
    const { result } = renderHook(() =>
      useCreateInvitation('server-1', api, vi.fn()),
    );
    act(() => result.current.setMaxUses('0'));
    await act(async () => result.current.submit());
    expect(result.current.usesError).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
  });
  it('does not reveal or notify a late creation after leaving the screen', async () => {
    const api = adapter();
    const late = deferred<CreatedInvitation>();
    const changed = vi.fn();
    vi.mocked(api.create).mockReturnValueOnce(late.promise);
    const { result, unmount } = renderHook(() =>
      useCreateInvitation('server-1', api, changed),
    );
    act(() => {
      void result.current.submit();
    });
    unmount();
    await act(async () => late.resolve(created));
    expect(vi.mocked(api.create).mock.calls[0][2].aborted).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });
  it('retains a failed revocation for retry and removes only after confirmation', async () => {
    const api = adapter();
    const removed = vi.fn();
    vi.mocked(api.revoke).mockRejectedValueOnce(
      new InvitationError('network_error'),
    );
    const { result } = renderHook(() =>
      useRevokeInvitation('server-1', api, removed),
    );
    await act(async () => result.current.confirm());
    expect(api.revoke).not.toHaveBeenCalled();
    act(() => result.current.select(row.id));
    await act(async () => result.current.confirm());
    expect(removed).not.toHaveBeenCalled();
    expect(result.current.pendingId).toBe(row.id);
    await act(async () => result.current.confirm());
    expect(removed).toHaveBeenCalledWith(row.id);
    expect(result.current.confirmation).toContain('revocada');
  });
  it('prevents a repeated revoke and ignores its completion after unmount', async () => {
    const api = adapter();
    const late = deferred<void>();
    const removed = vi.fn();
    vi.mocked(api.revoke).mockReturnValue(late.promise);
    const { result, unmount } = renderHook(() =>
      useRevokeInvitation('server-1', api, removed),
    );
    act(() => result.current.select(row.id));
    act(() => {
      void result.current.confirm();
      void result.current.confirm();
      result.current.select();
    });
    expect(api.revoke).toHaveBeenCalledTimes(1);
    expect(result.current.pendingId).toBe(row.id);
    unmount();
    await act(async () => late.resolve());
    expect(removed).not.toHaveBeenCalled();
  });
});
