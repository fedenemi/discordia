import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { LiveGatewayProvider } from '../live/LiveGatewayProvider';
import { fakeLiveGateway } from '../live/liveGateway.test-support';
import {
  OwnershipTransferError,
  type OwnershipTransfer,
  type OwnershipTransfersAdapter,
} from './ownershipTransfers';
import {
  OwnershipTransferOffersProvider,
  useOwnershipTransferOfferServers,
  useOwnershipTransferOffers,
  type OfferedServer,
} from './ownershipTransferOffers';
import {
  deferred,
  ownerSession,
  ownershipAdapter,
  pendingTransfer,
  serverId,
  targetSession,
  transfer,
} from './testFixtures';

const otherServerId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const listed: readonly OfferedServer[] = [
  { id: serverId, name: 'Ajedrez' },
  { id: otherServerId, name: 'Cocina' },
];
const EVENT = 'server.ownership_transfer.changed';

/** Mount the session owner as a client does: socket, offers, listed servers. */
function mount(
  adapter: OwnershipTransfersAdapter,
  servers: readonly OfferedServer[] = listed,
) {
  const live = fakeLiveGateway();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LiveGatewayProvider gateway={live.gateway}>
      <OwnershipTransferOffersProvider adapter={adapter}>
        {children}
      </OwnershipTransferOffersProvider>
    </LiveGatewayProvider>
  );
  const view = renderHook(
    () => {
      useOwnershipTransferOfferServers(servers);
      return useOwnershipTransferOffers();
    },
    { wrapper },
  );
  return { live, ...view };
}

/** Answer the pending read per server; unlisted servers have no request. */
function pendingBy(
  adapter: OwnershipTransfersAdapter,
  rows: Record<string, OwnershipTransfer | null>,
) {
  vi.mocked(adapter.pending).mockImplementation(async (id) => rows[id] ?? null);
}

beforeEach(() => setActiveSession(targetSession));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});

describe('ownership transfer offers', () => {
  it('finds the offer of a listed server at sign-in without opening its settings', async () => {
    const adapter = ownershipAdapter();
    pendingBy(adapter, { [serverId]: pendingTransfer });
    const { result } = mount(adapter);
    await waitFor(() =>
      expect(result.current.offers).toEqual([pendingTransfer]),
    );
    expect(result.current.serverNames.get(serverId)).toBe('Ajedrez');
    expect(adapter.pending).toHaveBeenCalledWith(
      otherServerId,
      expect.any(AbortSignal),
    );
  });

  it('offers nothing to the proposer, who reads the same pending request', async () => {
    setActiveSession(ownerSession);
    const adapter = ownershipAdapter();
    pendingBy(adapter, { [serverId]: pendingTransfer });
    const { result } = mount(adapter);
    await waitFor(() => expect(adapter.pending).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(result.current.offers).toEqual([]);
  });

  it('reads the server named by the live event and drops a withdrawn offer', async () => {
    const adapter = ownershipAdapter();
    const { result, live } = mount(adapter, []);
    pendingBy(adapter, { [serverId]: pendingTransfer });
    act(() => live.emit(EVENT, { server_id: 'not-a-uuid' }));
    act(() => live.emit(EVENT, { server_id: serverId }));
    await waitFor(() =>
      expect(result.current.offers).toEqual([pendingTransfer]),
    );
    expect(adapter.pending).toHaveBeenCalledTimes(1);
    pendingBy(adapter, {});
    act(() => live.emit(EVENT, { server_id: serverId }));
    await waitFor(() => expect(result.current.offers).toEqual([]));
  });

  it('asks again about every known server when a change may have been missed', async () => {
    const adapter = ownershipAdapter();
    const { result, live } = mount(adapter);
    await waitFor(() => expect(adapter.pending).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    pendingBy(adapter, {
      [otherServerId]: { ...pendingTransfer, serverId: otherServerId },
    });
    act(() => live.resync());
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    expect(adapter.pending).toHaveBeenCalledTimes(4);
  });

  it('follows a change during a read with exactly one more read', async () => {
    const adapter = ownershipAdapter();
    const first = deferred<OwnershipTransfer | null>();
    vi.mocked(adapter.pending)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(pendingTransfer);
    const { result, live } = mount(adapter, [listed[0]]);
    act(() => live.emit(EVENT, { server_id: serverId }));
    act(() => live.emit(EVENT, { server_id: serverId }));
    expect(adapter.pending).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(null));
    await waitFor(() =>
      expect(result.current.offers).toEqual([pendingTransfer]),
    );
    expect(adapter.pending).toHaveBeenCalledTimes(2);
  });

  it('sends one answer and removes the offer once Servers confirms it', async () => {
    const adapter = ownershipAdapter();
    pendingBy(adapter, { [serverId]: pendingTransfer });
    const { result } = mount(adapter);
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    let confirmed: OwnershipTransfer | null = null;
    await act(async () => {
      const sent = result.current.answer(pendingTransfer, 'accepted');
      void result.current.answer(pendingTransfer, 'rejected');
      confirmed = await sent;
    });
    expect(confirmed).toEqual(transfer('accepted'));
    expect(adapter.resolve).toHaveBeenCalledExactlyOnceWith(
      serverId,
      pendingTransfer.id,
      'accepted',
      expect.any(AbortSignal),
    );
    expect(result.current.offers).toEqual([]);
    expect(result.current.answering).toBeNull();
  });

  it('reads the request again instead of repeating an unconfirmed answer', async () => {
    const adapter = ownershipAdapter();
    pendingBy(adapter, { [serverId]: pendingTransfer });
    vi.mocked(adapter.resolve).mockRejectedValue(new Error('offline'));
    const { result } = mount(adapter, [listed[0]]);
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    // The lost answer was applied after all: the request is no longer pending.
    pendingBy(adapter, {});
    let confirmed: OwnershipTransfer | null = pendingTransfer;
    await act(async () => {
      confirmed = await result.current.answer(pendingTransfer, 'accepted');
    });
    expect(confirmed).toBeNull();
    expect(result.current.error?.code).toBe('uncertain');
    expect(adapter.resolve).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.offers).toEqual([]));
  });

  it('keeps the offer and says why when the answer was not applied', async () => {
    const adapter = ownershipAdapter();
    pendingBy(adapter, { [serverId]: pendingTransfer });
    vi.mocked(adapter.resolve).mockRejectedValue(
      new OwnershipTransferError('uncertain'),
    );
    const { result } = mount(adapter, [listed[0]]);
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    await act(async () => {
      await result.current.answer(pendingTransfer, 'rejected');
    });
    await waitFor(() => expect(adapter.pending).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(result.current.error?.message).toContain('No pudimos confirmar');
    expect(result.current.offers).toEqual([pendingTransfer]);
    expect(result.current.answering).toBeNull();
  });

  it('keeps what is shown when a read fails', async () => {
    const adapter = ownershipAdapter();
    pendingBy(adapter, { [serverId]: pendingTransfer });
    const { result, live } = mount(adapter, [listed[0]]);
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    vi.mocked(adapter.pending).mockRejectedValue(
      new OwnershipTransferError('service_unavailable'),
    );
    act(() => live.resync());
    await waitFor(() => expect(adapter.pending).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(result.current.offers).toEqual([pendingTransfer]);
  });

  it('retires the offers and a late read when another account signs in', async () => {
    const adapter = ownershipAdapter();
    const late = deferred<OwnershipTransfer | null>();
    vi.mocked(adapter.pending).mockReturnValueOnce(late.promise);
    const { result } = mount(adapter, [listed[0]]);
    const signal = vi.mocked(adapter.pending).mock.calls[0][1];
    act(() => setActiveSession(ownerSession));
    expect(signal.aborted).toBe(true);
    await act(async () => late.resolve(pendingTransfer));
    expect(result.current.offers).toEqual([]);
    expect(adapter.pending).toHaveBeenCalledTimes(2);
  });

  it('has no offers and confirms nothing without a provider', async () => {
    const { result } = renderHook(() => {
      useOwnershipTransferOfferServers(listed);
      return useOwnershipTransferOffers();
    });
    expect(result.current.offers).toEqual([]);
    await expect(
      result.current.answer(pendingTransfer, 'accepted'),
    ).resolves.toBeNull();
  });
});
