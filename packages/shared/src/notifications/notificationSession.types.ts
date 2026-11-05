import type { ReactNode } from 'react';
import type { ServerUnreadSnapshot, UnreadAdapter } from './unread';
import type { UnreadLiveAdapter } from './unreadLive';

export type UnreadHealth =
  'loading' | 'live' | 'stale' | 'recovering' | 'error';
export type NotificationSessionProps = Readonly<{
  children: ReactNode;
  adapter: UnreadAdapter;
  liveAdapter: UnreadLiveAdapter;
  canAlert?: () => boolean;
}>;

/** One owner above navigation. Scope registration is additive across loaded pages;
 * only explicit removal or authoritative denial may evict a represented scope.
 * Platform lifecycle bridges call these operations using browser/native events.
 */
export type NotificationSessionState = Readonly<{
  muteAdapter?: UnreadAdapter;
  snapshots: Readonly<Record<string, ServerUnreadSnapshot>>;
  health: UnreadHealth;
  scopeHealth: Readonly<Record<string, UnreadHealth>>;
  loading: boolean;
  error: string;
  markingAll: boolean;
  markAllError: string;
  retainScopes(serverIds: readonly string[]): void;
  removeScopes(serverIds: readonly string[]): void;
  invalidate(serverId: string): void;
  retry(): void;
  markAll(): Promise<void>;
  suspend(): void;
  resume(): void;
  focus(): void;
}>;
