import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  CustomEmojiError,
  validateCustomEmojiUpload,
  type CustomEmoji,
  type CustomEmojiCatalog,
  type CustomEmojiImage,
  type CustomEmojisAdapter,
} from './customEmojis';

type View = Readonly<{
  catalog?: CustomEmojiCatalog;
  loading: boolean;
  pending: boolean;
  error: string;
  mutationError: string;
  acknowledged?: Readonly<{ kind: 'uploaded' | 'deleted'; emoji: CustomEmoji }>;
}>;
const initial: View = {
  loading: false,
  pending: false,
  error: '',
  mutationError: '',
};
function identity() {
  const session = getActiveSession();
  return session
    ? `${session.identity.userId}/${session.identity.sessionId}`
    : '';
}
function message(failure: unknown, fallback: CustomEmojiError['code']) {
  return failure instanceof CustomEmojiError
    ? failure
    : new CustomEmojiError(fallback);
}

type Owner = {
  scope: number;
  read?: AbortController;
  view: View;
  set: (patch: Partial<View>) => void;
};

/** Reads are idempotent, so a newer read aborts and supersedes an older one. */
async function readCatalog(
  owner: Owner,
  serverId: string,
  adapter: CustomEmojisAdapter,
) {
  owner.read?.abort();
  const controller = new AbortController();
  owner.read = controller;
  const scope = owner.scope;
  owner.set({ loading: true, error: '' });
  try {
    const catalog = await adapter.read(serverId, controller.signal);
    if (scope !== owner.scope || controller.signal.aborted) return;
    owner.set({ catalog, loading: false });
  } catch (failure) {
    if (scope !== owner.scope || controller.signal.aborted) return;
    const error = message(failure, 'temporary');
    owner.set({
      loading: false,
      error: error.message,
      ...(error.code === 'denied' || error.code === 'unavailable'
        ? { catalog: undefined }
        : {}),
    });
  }
}

/** One mutation at a time. Success and every non-definite failure re-read the
 * catalog: the list on screen is always Servers' state, never a local guess.
 */
async function mutate(
  owner: Owner,
  serverId: string,
  adapter: CustomEmojisAdapter,
  run: () => Promise<View['acknowledged']>,
) {
  if (owner.view.pending) return false;
  const scope = owner.scope;
  owner.set({ pending: true, mutationError: '' });
  try {
    const acknowledged = await run();
    if (scope !== owner.scope) return false;
    owner.set({ pending: false, acknowledged });
    void readCatalog(owner, serverId, adapter);
    return true;
  } catch (failure) {
    if (scope !== owner.scope) return false;
    const error = message(failure, 'uncertain');
    owner.set({ pending: false, mutationError: error.message });
    if (!['name', 'format', 'too_large', 'validation'].includes(error.code))
      void readCatalog(owner, serverId, adapter);
    return false;
  }
}

function useOwner(serverId: string, login: string) {
  const [view, setView] = useState<View>(initial);
  const owner = useRef<Owner>({ scope: 0, view: initial, set: () => {} });
  owner.current.set = (patch) => {
    owner.current.view = { ...owner.current.view, ...patch };
    setView(owner.current.view);
  };
  useEffect(() => {
    const current = owner.current;
    current.scope += 1;
    current.set(initial);
    return () => {
      current.scope += 1;
      current.read?.abort();
    };
  }, [serverId, login]);
  return { view, owner: owner.current };
}

/**
 * Shared catalog owner for the management section, message rendering and the
 * emoji/reaction pickers. Any current member may read; `canManage` only decides
 * whether platforms show upload/delete controls (Servers enforces CA4).
 * Changing server or logical login retires late results. There is no polling:
 * platforms call `refresh` when the user opens a picker or the section.
 */
export function useCustomEmojis(
  serverId: string,
  adapter: CustomEmojisAdapter | undefined,
  active = true,
) {
  const login = useSyncExternalStore(subscribeToSession, identity, identity);
  const { view, owner } = useOwner(serverId, login);
  useEffect(() => {
    if (active && adapter && login) void readCatalog(owner, serverId, adapter);
  }, [owner, serverId, adapter, active, login]);
  useLiveRefresh(
    ['server.emojis.changed'],
    () => {
      if (active && adapter && login)
        void readCatalog(owner, serverId, adapter);
    },
    serverId,
  );
  const catalog =
    view.catalog?.serverId === serverId ? view.catalog : undefined;
  return {
    ...view,
    catalog,
    available: Boolean(adapter && login),
    canManage: catalog?.canManage === true,
    refresh: () =>
      adapter ? readCatalog(owner, serverId, adapter) : Promise.resolve(),
    validateUpload: (name: string, image?: CustomEmojiImage) =>
      validateCustomEmojiUpload(catalog, name, image),
    upload: async (name: string, image?: CustomEmojiImage) => {
      const invalid = validateCustomEmojiUpload(catalog, name, image);
      if (!adapter || invalid || !image) {
        owner.set({ mutationError: invalid ?? '' });
        return false;
      }
      return mutate(owner, serverId, adapter, async () => ({
        kind: 'uploaded',
        emoji: await adapter.upload(serverId, name, image),
      }));
    },
    remove: (emoji: CustomEmoji) =>
      adapter && catalog?.canManage
        ? mutate(owner, serverId, adapter, async () => {
            await adapter.remove(serverId, emoji.id);
            return { kind: 'deleted', emoji };
          })
        : Promise.resolve(false),
    clearMutationError: () => owner.set({ mutationError: '' }),
  };
}
