import type { DirectRecipient } from '@discordia/shared';
import { createContext, useContext } from 'react';

export const TABS = [
  { id: 'servers', label: 'Servidores', icon: 'grid' },
  { id: 'messages', label: 'Mensajes', icon: 'message' },
  { id: 'notifications', label: 'Notificaciones', icon: 'bell' },
  { id: 'you', label: 'Vos', icon: 'user' },
] as const;
export type TabId = (typeof TABS)[number]['id'];

/** A channel to open in the servers tab; `nonce` makes a repeat request new. */
export type ChannelTarget = Readonly<{
  serverId: string;
  channelId: string;
  nonce: number;
}>;

/**
 * Cross-tab navigation for the signed-in workspace. Features call these instead
 * of knowing about each other: a profile sheet can open a direct message, and a
 * notification can open a channel, without importing the other feature.
 */
export type WorkspaceNavigation = Readonly<{
  openProfile(userId: string): void;
  /** Select a direct-message recipient and show the Mensajes tab. */
  openDirect(recipient: DirectRecipient): void;
  openChannel(serverId: string, channelId: string): void;
}>;

const idle: WorkspaceNavigation = {
  openProfile: () => undefined,
  openDirect: () => undefined,
  openChannel: () => undefined,
};

export const NavigationContext = createContext<WorkspaceNavigation>(idle);

export function useWorkspaceNavigation(): WorkspaceNavigation {
  return useContext(NavigationContext);
}
