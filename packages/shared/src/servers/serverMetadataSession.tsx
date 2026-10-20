import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import type { ServersAdapter, ServerSummary } from './servers';
import {
  ServerMetadataCoordinator,
  type MetadataObservation,
} from './serverMetadataCoordinator';

const Context = createContext<ServerMetadataCoordinator | undefined>(undefined);
export function ServerMetadataSessionProvider({
  adapter,
  children,
}: PropsWithChildren<{ adapter: ServersAdapter }>) {
  const coordinator = useMemo(
    () => new ServerMetadataCoordinator(adapter),
    [adapter],
  );
  useEffect(() => {
    coordinator.mount();
    return () => coordinator.dispose();
  }, [coordinator]);
  return <Context.Provider value={coordinator}>{children}</Context.Provider>;
}
const empty: Readonly<Record<string, MetadataObservation>> = {};
const noSubscribe = () => () => {};
const emptySnapshot = () => empty;
export function useServerMetadataSession() {
  const coordinator = useContext(Context);
  const observations = useSyncExternalStore(
    coordinator?.subscribe ?? noSubscribe,
    coordinator?.getSnapshot ?? emptySnapshot,
    coordinator?.getSnapshot ?? emptySnapshot,
  );
  return { coordinator, observations };
}
/** Consumers retain only rendered identities; loaded/filtered-out memberships are not enumerated. */
export function useServerMetadataScopes(ids: readonly string[]) {
  const coordinator = useContext(Context);
  const key = [...new Set(ids)].sort().join(',');
  useEffect(
    () => coordinator?.retain(key ? key.split(',') : []),
    [coordinator, key],
  );
}
/**
 * Merge the immutable observation read by the subscribing hook, preserving channel
 * authorization and owner fields. Reading a mutable coordinator here would hide
 * the data dependency from React Compiler and could freeze a detail heading while
 * its independently subscribed sidebar already displays the newer revision.
 */
export function mergeServerMetadata<T extends ServerSummary>(
  value: T,
  observation?: MetadataObservation,
): T {
  const observed = observation?.data;
  if (
    !observed ||
    (value.settingsVersion &&
      BigInt(value.settingsVersion) > BigInt(observed.settingsVersion))
  )
    return value;
  return {
    ...value,
    name: observed.name,
    iconUrl: observed.iconUrl,
    bannerUrl: observed.bannerUrl,
    settingsVersion: observed.settingsVersion,
    ...('canManageServerSettings' in value &&
    observation?.canManage !== undefined
      ? { canManageServerSettings: observation.canManage }
      : {}),
  };
}
