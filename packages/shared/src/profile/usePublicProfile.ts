import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { subscribeToSession } from '../auth/activeSession';
import { useLiveEvent, useLiveResync } from '../live/LiveGatewayProvider';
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
  // The profile being shown was edited, or the session socket asks for a
  // re-read: read it again. Edits to other accounts are ignored.
  useLiveEvent('user.profile.updated', (dispatch) => {
    if (active && target && dispatch.data.user_id === target)
      controller.refresh();
  });
  useLiveResync(() => {
    if (active && target) controller.refresh();
  });
  return {
    ...state,
    refresh: controller.refresh,
    retryServers: controller.retryServers,
    loadMore: controller.loadMore,
  };
}
