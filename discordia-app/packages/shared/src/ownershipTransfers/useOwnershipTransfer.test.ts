import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { OwnershipTransferError } from './ownershipTransfers';
import { useOwnershipTransfer } from './useOwnershipTransfer';
import {
  deferred,
  ownerSession,
  ownershipAdapter,
  pendingTransfer,
  serverId,
  targetMembershipId,
  transfer,
} from './testFixtures';

beforeEach(() => setActiveSession(ownerSession));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});

async function ready(result: {
  current: ReturnType<typeof useOwnershipTransfer>;
}) {
  await waitFor(() => expect(result.current.loading).toBe(false));
}

describe('ownership transfer state', () => {
  it('loads participant-visible pending state and treats absence as empty', async () => {
    const adapter = ownershipAdapter();
    vi.mocked(adapter.pending).mockResolvedValueOnce(pendingTransfer);
    const { result } = renderHook(() =>
      useOwnershipTransfer(serverId, adapter, vi.fn()),
    );
    await ready(result);
    expect(result.current.transfer).toEqual(pendingTransfer);
    vi.mocked(adapter.pending).mockResolvedValueOnce(null);
    await act(() => result.current.refresh());
    expect(result.current.transfer).toBeNull();
  });

  it('serializes duplicate proposal submits', async () => {
    const adapter = ownershipAdapter();
    const pending = deferred<typeof pendingTransfer>();
    vi.mocked(adapter.propose).mockReturnValue(pending.promise);
    const { result } = renderHook(() =>
      useOwnershipTransfer(serverId, adapter, vi.fn()),
    );
    await ready(result);
    act(() => {
      void result.current.propose(targetMembershipId);
      void result.current.propose(targetMembershipId);
    });
    expect(adapter.propose).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(pendingTransfer));
    expect(result.current.transfer).toEqual(pendingTransfer);
  });

  it('refreshes server navigation exactly once after acceptance', async () => {
    const adapter = ownershipAdapter();
    vi.mocked(adapter.pending).mockResolvedValue(pendingTransfer);
    const refreshServer = vi.fn(async () => undefined);
    const { result } = renderHook(() =>
      useOwnershipTransfer(serverId, adapter, refreshServer),
    );
    await ready(result);
    await act(() => result.current.decide('accepted'));
    expect(adapter.resolve).toHaveBeenCalledExactlyOnceWith(
      serverId,
      pendingTransfer.id,
      'accepted',
      expect.any(AbortSignal),
    );
    expect(refreshServer).toHaveBeenCalledOnce();
    expect(result.current.transfer).toEqual(transfer('accepted'));
  });

  it('does not refresh or change the current owner after rejection', async () => {
    const adapter = ownershipAdapter();
    vi.mocked(adapter.pending).mockResolvedValue(pendingTransfer);
    const refreshServer = vi.fn(async () => undefined);
    const { result } = renderHook(() =>
      useOwnershipTransfer(serverId, adapter, refreshServer),
    );
    await ready(result);
    await act(() => result.current.decide('rejected'));
    expect(refreshServer).not.toHaveBeenCalled();
    expect(result.current.transfer).toEqual(transfer('rejected'));
  });

  it('keeps the exact captured proposal after uncertainty and retries only explicitly', async () => {
    const adapter = ownershipAdapter();
    vi.mocked(adapter.propose)
      .mockRejectedValueOnce(new OwnershipTransferError('uncertain'))
      .mockResolvedValueOnce(pendingTransfer);
    const { result } = renderHook(() =>
      useOwnershipTransfer(serverId, adapter, vi.fn()),
    );
    await ready(result);
    await act(() => result.current.propose(targetMembershipId));
    expect(result.current.uncertain).toEqual({
      operation: 'propose',
      targetMembershipId,
    });
    expect(adapter.propose).toHaveBeenCalledTimes(1);
    await act(() => result.current.retryUncertain());
    expect(adapter.propose).toHaveBeenNthCalledWith(
      2,
      serverId,
      targetMembershipId,
      expect.any(AbortSignal),
    );
    expect(result.current.uncertain).toBeNull();
  });

  it('retains an uncertain decision across token renewal but clears it for another login', async () => {
    const adapter = ownershipAdapter();
    vi.mocked(adapter.pending).mockResolvedValue(pendingTransfer);
    vi.mocked(adapter.resolve).mockRejectedValue(
      new OwnershipTransferError('uncertain'),
    );
    const { result } = renderHook(() =>
      useOwnershipTransfer(serverId, adapter, vi.fn()),
    );
    await ready(result);
    await act(() => result.current.decide('accepted'));
    act(() =>
      setActiveSession({ ...ownerSession, accessToken: 'renewed-access' }),
    );
    expect(result.current.uncertain).toMatchObject({
      operation: 'resolve',
      decision: 'accepted',
      transferId: pendingTransfer.id,
    });
    act(() =>
      setActiveSession({
        ...ownerSession,
        identity: {
          ...ownerSession.identity,
          sessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        },
      }),
    );
    expect(result.current.transfer).toBeNull();
    expect(result.current.uncertain).toBeNull();
  });

  it('aborts and ignores an old pending read after the server changes', async () => {
    const adapter = ownershipAdapter();
    const oldRead = deferred<typeof pendingTransfer>();
    vi.mocked(adapter.pending).mockReturnValueOnce(oldRead.promise);
    const { result, rerender } = renderHook(
      ({ id }) => useOwnershipTransfer(id, adapter, vi.fn()),
      { initialProps: { id: serverId } },
    );
    const oldSignal = vi.mocked(adapter.pending).mock.calls[0][1];
    rerender({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });
    await act(async () => oldRead.resolve(pendingTransfer));
    expect(oldSignal.aborted).toBe(true);
    await ready(result);
    expect(result.current.transfer).toBeNull();
  });
});
