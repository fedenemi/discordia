import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { useLiveEvent, useLiveResync } from '../live/LiveGatewayProvider';
import { validUuid } from '../notifications/gatewayUnreadLiveProtocol';
import {
  OwnershipTransferError,
  type OwnershipTransfer,
  type OwnershipTransferDecision,
  type OwnershipTransfersAdapter,
} from './ownershipTransfers';

/** A server the user sees listed; the name is used for wording only. */
export type OfferedServer = Readonly<{ id: string; name: string }>;

export type OwnershipTransferOffersState = Readonly<{
  /** Pending transfers addressed to the signed-in user, oldest first. */
  offers: readonly OwnershipTransfer[];
  serverNames: ReadonlyMap<string, string>;
  /** Id of the transfer whose answer is in flight. */
  answering: string | null;
  error: OwnershipTransferError | null;
}>;

const EMPTY: OwnershipTransferOffersState = {
  offers: [],
  serverNames: new Map(),
  answering: null,
  error: null,
};
const activeUserId = () => getActiveSession()?.identity.userId ?? null;

/**
 * Find the ownership transfers offered to the signed-in user for the whole
 * login, so the recipient is told without opening a server's settings.
 *
 * Servers has no "offers addressed to me" read. The only read is one server's
 * pending request, which answers 404 to everyone but its two participants. So
 * this owner asks once per listed server after sign-in, asks again when the
 * session socket reports that a change may have been missed, and asks about a
 * single server when `server.ownership_transfer.changed` names it. A server on
 * a page of the list that was never loaded is therefore found only through
 * that live event.
 *
 * Nothing here authorizes: Servers revalidates both participants on every
 * answer. An answer is sent once. When it fails, the pending request is read
 * again instead of repeating the command, because a write whose reply was lost
 * may already have changed the owner. Reads and answers belong to one user:
 * a different account aborts them and starts empty.
 */
export class OwnershipTransferOffers {
  private state = EMPTY;
  private listeners = new Set<() => void>();
  private watched = new Set<string>();
  /** Servers being read; `true` when another read was asked for meanwhile. */
  private reading = new Map<string, boolean>();
  private controller?: AbortController;
  private userId: string | null = null;
  private unsubscribe?: () => void;

  constructor(private adapter: OwnershipTransfersAdapter) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getSnapshot = () => this.state;

  mount() {
    this.controller = new AbortController();
    this.reading.clear();
    this.userId = activeUserId();
    this.unsubscribe = subscribeToSession(this.sessionChanged);
    this.resync();
  }
  dispose() {
    this.unsubscribe?.();
    this.controller?.abort();
  }

  /** Replace the listed servers; only the ones not asked about yet are read. */
  watch(servers: readonly OfferedServer[]) {
    const added = servers.filter((server) => !this.watched.has(server.id));
    this.watched = new Set(servers.map((server) => server.id));
    this.set({
      serverNames: new Map(servers.map((server) => [server.id, server.name])),
    });
    added.forEach((server) => void this.read(server.id));
  }

  /** The live event carries only the server; its request is read here. */
  changed(serverId: string) {
    void this.read(serverId);
  }

  /** Ask again about every known server, or about one of them. */
  resync(serverId?: string) {
    const known = new Set([
      ...this.watched,
      ...this.state.offers.map((offer) => offer.serverId),
    ]);
    known.forEach((id) => {
      if (!serverId || id === serverId) void this.read(id);
    });
  }

  /** Accept or reject one offer. Resolves with the confirmed transfer, or
   * `null` when nothing was confirmed; the reason is then in `error`.
   */
  async answer(
    offer: OwnershipTransfer,
    decision: OwnershipTransferDecision,
  ): Promise<OwnershipTransfer | null> {
    const signal = this.controller?.signal;
    if (!signal || signal.aborted || this.state.answering) return null;
    this.set({ answering: offer.id, error: null });
    try {
      const resolved = await this.adapter.resolve(
        offer.serverId,
        offer.id,
        decision,
        signal,
      );
      if (signal.aborted) return null;
      this.set({
        answering: null,
        offers: this.state.offers.filter((item) => item.id !== offer.id),
      });
      return resolved;
    } catch (reason) {
      if (signal.aborted) return null;
      const error =
        reason instanceof OwnershipTransferError
          ? reason
          : new OwnershipTransferError('uncertain');
      this.set({ answering: null, error });
      void this.read(offer.serverId);
      return null;
    }
  }

  private sessionChanged = () => {
    const userId = activeUserId();
    if (userId === this.userId) return;
    this.controller?.abort();
    this.controller = new AbortController();
    this.reading.clear();
    this.userId = userId;
    this.set({ offers: [], answering: null, error: null });
    this.resync();
  };

  /** A change that arrives during a read asks for exactly one more read, so an
   * older response can never replace a newer state. A failed read keeps what
   * is shown: the next event or resync asks again, never a timer.
   */
  private async read(serverId: string) {
    const signal = this.controller?.signal;
    if (!signal || signal.aborted || !this.userId) return;
    if (this.reading.has(serverId)) {
      this.reading.set(serverId, true);
      return;
    }
    this.reading.set(serverId, false);
    let pending: OwnershipTransfer | null | undefined;
    try {
      pending = await this.adapter.pending(serverId, signal);
    } catch {
      pending = undefined;
    }
    if (signal.aborted) return;
    const again = this.reading.get(serverId);
    this.reading.delete(serverId);
    if (pending !== undefined) this.replace(serverId, pending);
    if (again) void this.read(serverId);
  }

  /** Keep the request only while it is pending and this user is its target;
   * the proposer reads the same row and must not be offered an answer.
   */
  private replace(serverId: string, pending: OwnershipTransfer | null) {
    const mine =
      pending?.status === 'pending' && pending.toUserId === this.userId
        ? pending
        : null;
    const shown = this.state.offers.find((item) => item.serverId === serverId);
    if (shown?.id === mine?.id) return;
    const others = this.state.offers.filter((item) => item !== shown);
    const offers = mine ? [...others, mine] : others;
    this.set({
      offers: offers.sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      ),
    });
  }

  private set(patch: Partial<OwnershipTransferOffersState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
}

const Context = createContext<OwnershipTransferOffers | undefined>(undefined);

/**
 * Own the offers for one login, above navigation, and feed them from the
 * session socket. Mount it inside `LiveGatewayProvider`; without that provider
 * the offers found at sign-in are still shown but nothing updates them.
 */
export function OwnershipTransferOffersProvider({
  adapter,
  children,
}: Readonly<{ adapter: OwnershipTransfersAdapter; children: ReactNode }>) {
  const owner = useMemo(() => new OwnershipTransferOffers(adapter), [adapter]);
  useEffect(() => {
    owner.mount();
    return () => owner.dispose();
  }, [owner]);
  // Addressed to the two participants only and sent outside the server
  // sequence, so the server is named in the payload, not on the frame.
  useLiveEvent('server.ownership_transfer.changed', (dispatch) => {
    const serverId = dispatch.data.server_id;
    if (validUuid(serverId)) owner.changed(serverId);
  });
  useLiveResync((resync) => owner.resync(resync.serverId));
  return <Context.Provider value={owner}>{children}</Context.Provider>;
}

const noSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY;

/** Offers and the answer command. Without a provider there are no offers. */
export function useOwnershipTransferOffers() {
  const owner = useContext(Context);
  const state = useSyncExternalStore(
    owner?.subscribe ?? noSubscribe,
    owner?.getSnapshot ?? emptySnapshot,
    owner?.getSnapshot ?? emptySnapshot,
  );
  const answer = useCallback(
    async (offer: OwnershipTransfer, decision: OwnershipTransferDecision) =>
      owner ? owner.answer(offer, decision) : null,
    [owner],
  );
  return { ...state, answer };
}

/** Tell the owner which servers the user sees listed. Call it from the one
 * place that owns the server list; a second caller would replace the first.
 */
export function useOwnershipTransferOfferServers(
  servers: readonly OfferedServer[],
): void {
  const owner = useContext(Context);
  const key = JSON.stringify(servers.map(({ id, name }) => [id, name]));
  useEffect(() => {
    const listed = JSON.parse(key) as [string, string][];
    owner?.watch(listed.map(([id, name]) => ({ id, name })));
  }, [owner, key]);
}
