import type { MutualServer, PublicProfileData } from './publicProfile';

export type PublicProfileState = Readonly<{
  status: 'closed' | 'loading' | 'ready' | 'unavailable' | 'error';
  profile: PublicProfileData | null;
  customStatus?: string;
  servers: readonly MutualServer[];
  serversLoading: boolean;
  serversError: string | null;
  hasMore: boolean;
}>;
export type PublicProfileModel = PublicProfileState &
  Readonly<{
    refresh(): void;
    retryServers(): void;
    loadMore(): void;
  }>;
export function emptyPublicProfile(
  status: PublicProfileState['status'],
): PublicProfileState {
  return {
    status,
    profile: null,
    servers: [],
    serversLoading: false,
    serversError: null,
    hasMore: false,
  };
}
export function isMutualServersEmpty(model: PublicProfileState): boolean {
  return (
    model.status === 'ready' &&
    !model.serversLoading &&
    !model.serversError &&
    !model.hasMore &&
    model.servers.length === 0
  );
}
