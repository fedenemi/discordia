import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { subscribeToSession } from '../auth/activeSession';
import type { PublicProfileAdapter } from './publicProfile';
import {
  PublicProfileController,
  publicProfileLoginKey,
} from './publicProfileController';
import type { PublicProfileModel } from './publicProfileView';
export { isMutualServersEmpty } from './publicProfileView';

/** Replacing any owner creates a blank snapshot during render; old fields never
 * flash while effects retire the previous request. Token renewal keeps the owner. */
export function usePublicProfile(
  adapter: PublicProfileAdapter,
  target: string | null,
  active = true,
): PublicProfileModel {
  const login = useSyncExternalStore(
    subscribeToSession,
    publicProfileLoginKey,
    publicProfileLoginKey,
  );
  const controller = useMemo(
    () => new PublicProfileController(adapter, target, login, active),
    [adapter, target, login, active],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot,
  );
  useEffect(() => {
    controller.refresh();
    return controller.retire;
  }, [controller]);
  return {
    ...state,
    refresh: controller.refresh,
    retryServers: controller.retryServers,
    loadMore: controller.loadMore,
  };
}
