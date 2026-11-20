import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { subscribeToSession } from '../auth/activeSession';
import type { ProfileSummariesReader } from '../profile/gatewayProfileNames';
import type { PresenceStatus } from '../presence/protocol';
import { serverSessionKey } from '../servers/serverRetirement';
import {
  MentionOptionsError,
  type MentionOptionsReader,
} from './mentionOptions';

export type ChannelPerson = Readonly<{
  userId: string;
  /** Display name, or a neutral fallback when the profile could not be read. */
  name: string;
  avatarUrl: string | null;
}>;

export type ChannelPeopleStatus = 'loading' | 'ready' | 'unavailable' | 'error';

type State = Readonly<{
  people: readonly ChannelPerson[];
  cursor: string | null;
  status: ChannelPeopleStatus;
  loadingMore: boolean;
}>;

const INITIAL: State = {
  people: [],
  cursor: null,
  status: 'loading',
  loadingMore: false,
};
const FALLBACK_NAME = 'Usuario';
const PAGE_SIZE = 50;

type Request = Readonly<{
  serverId: string;
  channelId: string;
  reader: MentionOptionsReader;
  profiles?: ProfileSummariesReader;
}>;

/** One page of people. A profile failure keeps the page with fallback names. */
async function readPeople(
  request: Request,
  cursor: string | undefined,
  signal: AbortSignal,
) {
  const page = await request.reader({
    serverId: request.serverId,
    channelId: request.channelId,
    kind: 'user',
    limit: PAGE_SIZE,
    cursor,
    signal,
  });
  const ids = page.options.map((option) => option.targetId);
  const profiles = await request.profiles?.(ids, signal).catch(() => undefined);
  const people = ids.map((userId) => ({
    userId,
    name: profiles?.get(userId)?.displayName ?? FALLBACK_NAME,
    avatarUrl: profiles?.get(userId)?.avatarUrl ?? null,
  }));
  return { people, cursor: page.nextCursor };
}

function append(
  previous: readonly ChannelPerson[],
  next: readonly ChannelPerson[],
): readonly ChannelPerson[] {
  const known = new Set(previous.map((person) => person.userId));
  return [...previous, ...next.filter((person) => !known.has(person.userId))];
}

type Stored = Readonly<{ key: string; state: State }>;
type Store = (change: (previous: Stored) => Stored) => void;

/** Load the first page for one scope; late answers of an old scope are dropped. */
function loadFirst(request: Request, key: string, store: Store) {
  const controller = new AbortController();
  readPeople(request, undefined, controller.signal)
    .then((page): State => ({ ...INITIAL, ...page, status: 'ready' }))
    .catch((error: unknown): State => {
      const refused =
        error instanceof MentionOptionsError && error.code === 'forbidden';
      return { ...INITIAL, status: refused ? 'unavailable' : 'error' };
    })
    .then((state) => {
      if (!controller.signal.aborted) store(() => ({ key, state }));
    });
  return controller;
}

/** Append the next page. A failure keeps what is loaded so it can be retried. */
async function loadNext(
  request: Request,
  cursor: string,
  controller: AbortController,
  update: (change: (previous: State) => State) => void,
) {
  update((previous) => ({ ...previous, loadingMore: true }));
  const page = await readPeople(request, cursor, controller.signal).catch(
    () => undefined,
  );
  if (controller.signal.aborted) return;
  update((previous) => ({
    ...previous,
    people: page ? append(previous.people, page.people) : previous.people,
    cursor: page ? page.cursor : previous.cursor,
    loadingMore: false,
  }));
}

/**
 * The people who can see a text channel, in the order they joined the server.
 *
 * This reads the mention selector (`kind: 'user'`), the only member listing an
 * ordinary member may call; the server roster is reserved for moderators. Two
 * consequences shape the result. It is a list of user ids enriched with
 * profiles, with no roles or membership data. And the selector answers only
 * callers who may currently send in the channel, hiding everything else behind
 * one refusal: that refusal is reported as `unavailable`, not as an error,
 * because a read-only or muted member has nothing to retry.
 *
 * Pages are loaded on demand. A change of channel or login starts over: the
 * previous list is masked at once and whatever its requests return late is
 * discarded. `enabled: false` (no text channel selected) reads nothing and
 * reports `unavailable`.
 */
export function useChannelPeople(
  serverId: string,
  channelId: string,
  reader: MentionOptionsReader,
  profiles?: ProfileSummariesReader,
  enabled = true,
) {
  const login = useSyncExternalStore(
    subscribeToSession,
    serverSessionKey,
    () => null,
  );
  const [attempt, setAttempt] = useState(0);
  const key = `${serverId}/${channelId}/${login ?? ''}/${attempt}/${enabled}`;
  const [stored, store] = useState<Stored>({ key, state: INITIAL });
  const state = stored.key === key ? stored.state : INITIAL;
  const active = useRef<AbortController | undefined>(undefined);
  const request = { serverId, channelId, reader, profiles };

  useEffect(() => {
    if (!login || !enabled) return;
    const controller = loadFirst(request, key, store);
    active.current = controller;
    return () => controller.abort();
    // The key names the scope; reader identities restart it as well.
  }, [key, reader, profiles]);

  function loadMore(): Promise<void> {
    const controller = active.current;
    if (!controller || !state.cursor || state.loadingMore) {
      return Promise.resolve();
    }
    return loadNext(request, state.cursor, controller, (change) =>
      store((previous) =>
        previous.key === key
          ? { key, state: change(previous.state) }
          : previous,
      ),
    );
  }

  return {
    people: state.people,
    status: enabled ? state.status : ('unavailable' as const),
    hasMore: state.cursor !== null,
    loadingMore: state.loadingMore,
    loadMore,
    retry: () => setAttempt((value) => value + 1),
  };
}

export type ChannelPeople = ReturnType<typeof useChannelPeople>;

export type ChannelPeopleGroup = Readonly<{
  key: 'online' | 'offline' | 'unknown';
  title: string;
  people: readonly ChannelPerson[];
}>;

const GROUP_TITLES = {
  online: 'En línea',
  offline: 'Desconectados',
  unknown: 'Sin datos de actividad',
} as const;

/**
 * Split people by live presence, keeping their order inside each group.
 * Anyone visibly connected (online, idle, do not disturb) counts as online.
 * A missing status means presence is not known for that person, which is not
 * the same as offline, so those people get their own group; when nothing is
 * known for anyone the list is returned as that single group and the caller
 * can show it without a heading. Empty groups are omitted.
 */
export function groupChannelPeople(
  people: readonly ChannelPerson[],
  statuses: ReadonlyMap<string, PresenceStatus>,
): readonly ChannelPeopleGroup[] {
  const groups: Record<ChannelPeopleGroup['key'], ChannelPerson[]> = {
    online: [],
    offline: [],
    unknown: [],
  };
  for (const person of people) {
    const status = statuses.get(person.userId.toLowerCase());
    groups[
      !status ? 'unknown' : status === 'offline' ? 'offline' : 'online'
    ].push(person);
  }
  return (['online', 'offline', 'unknown'] as const)
    .filter((key) => groups[key].length > 0)
    .map((key) => ({ key, title: GROUP_TITLES[key], people: groups[key] }));
}
