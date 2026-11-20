import {
  useOptionalDirectSession,
  usePresence,
  type DirectMessagesViewModel,
  type DirectRecipient,
  type PresenceStatus,
} from '@discordia/shared';
import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import { Avatar, type PresenceTone } from '../../design/primitives';

const TONES: Record<PresenceStatus, PresenceTone> = {
  online: 'online',
  idle: 'idle',
  do_not_disturb: 'busy',
  offline: 'offline',
};

/**
 * Presence dot for one user. `undefined` (no dot) means the status is not
 * known: without a presence connection nobody is shown as offline by mistake.
 */
export function usePresenceTone(userId: string | undefined) {
  const snapshot = usePresence(userId ? [userId] : []);
  return presenceToneFor(
    userId ? snapshot.statuses.get(userId.toLowerCase()) : undefined,
  );
}

/** Dot for an already-read status; lists read presence once for all rows. */
export function presenceToneFor(
  status: PresenceStatus | undefined,
): PresenceTone | undefined {
  return status ? TONES[status] : undefined;
}

type PresenceAvatarProps = {
  userId: string;
  name: string;
  src?: string | null;
  size?: number;
};

/** Avatar that subscribes to its user's presence while it is on screen. */
export function PresenceAvatar({ userId, ...avatar }: PresenceAvatarProps) {
  return <Avatar {...avatar} presence={usePresenceTone(userId)} />;
}

const noSubscribe = () => () => undefined;
const noModel = () => undefined;

/** The direct-messages model, or `undefined` when the feature is not wired. */
export function useDirects(): DirectMessagesViewModel | undefined {
  const session = useOptionalDirectSession();
  return useSyncExternalStore(
    session?.subscribe ?? noSubscribe,
    session?.getSnapshot ?? noModel,
  );
}

export type PeopleActions = {
  /** Shows a user's profile card. */
  openProfile: (userId: string) => void;
  /** Opens (or starts) the direct conversation with a user. */
  openDirect: (recipient: DirectRecipient) => void;
};

const PeopleContext = createContext<PeopleActions>({
  openProfile: () => undefined,
  openDirect: () => undefined,
});

/**
 * Cross-feature navigation to people. Message rows, search results and the
 * notification centre all need "show this user" and "message this user"
 * without knowing who owns the profile card or the DM view.
 */
export function PeopleProvider({
  actions,
  children,
}: {
  actions: PeopleActions;
  children: ReactNode;
}) {
  return (
    <PeopleContext.Provider value={actions}>{children}</PeopleContext.Provider>
  );
}

export function usePeople(): PeopleActions {
  return useContext(PeopleContext);
}
