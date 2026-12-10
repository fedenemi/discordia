import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { subscribeToSession } from '../auth/activeSession';
import type {
  ProfileNamesReader,
  ProfileSummariesReader,
} from '../profile/gatewayProfileNames';
import { serverSessionKey } from '../servers/serverRetirement';
import { mentionKey } from './mentions';
import {
  MentionOptionsError,
  type MentionOption,
  type MentionOptionKind,
  type MentionOptionsReader,
} from './mentionOptions';

const empty = () => ({
  options: [] as readonly MentionOption[],
  names: new Map<string, string>() as ReadonlyMap<string, string>,
  cursor: null as string | null,
  loading: false,
  loaded: false,
  namesUnavailable: false,
  canMentionEveryone: false,
  error: undefined as MentionOptionsError | undefined,
  query: '',
});
type State = ReturnType<typeof empty>;

/** Pages belong to channel, kind and logical login, not rotating access tokens.
 * Scope changes mask previous data before effects cancel I/O; generation fencing
 * rejects non-cooperative adapters and old event handlers. Filtering covers only
 * loaded names and UUID fallbacks; hasMore explicitly indicates incomplete search.
 */
export function useMentionOptions(
  serverId: string,
  channelId: string,
  kind: MentionOptionKind,
  reader: MentionOptionsReader,
  profiles?: ProfileNamesReader | ProfileSummariesReader,
  query?: string,
) {
  const login = useSyncExternalStore(
    subscribeToSession,
    serverSessionKey,
    () => null,
  );
  const scope = useMemo(
    () => ({
      login,
      generation: 0,
      active: undefined as AbortController | undefined,
      alive: true,
    }),
    [serverId, channelId, kind, login, reader, profiles],
  );
  const current = useRef(scope);
  current.current = scope;
  const [stored, store] = useState({ scope, state: empty() });
  const state = stored.scope === scope ? stored.state : empty();
  const valid = (controller?: AbortController) =>
    scope.alive &&
    current.current === scope &&
    serverSessionKey() === login &&
    (!controller ||
      (scope.active === controller && !controller.signal.aborted));
  const update = (change: (previous: State) => State) => {
    const generation = scope.generation;
    store((previous) =>
      valid() && scope.generation === generation
        ? {
            scope,
            state: change(previous.scope === scope ? previous.state : empty()),
          }
        : previous,
    );
  };
  const load = (cursor?: string) =>
    loadPage(
      { serverId, channelId, kind, reader, profiles, scope, valid, update },
      cursor,
    );
  useEffect(() => {
    scope.alive = true;
    if (login) void load();
    return () => {
      scope.alive = false;
      scope.active?.abort();
    };
    // Scope owns all request inputs; callbacks never replace the owner.
  }, [scope]);
  const normalizedQuery = (query !== undefined ? query : state.query)
    .normalize('NFC')
    .toLocaleLowerCase();
  const options = state.options
    .map((option) => ({
      ...option,
      label:
        option.kind === 'role'
          ? option.name
          : (state.names.get(option.targetId) ?? option.targetId),
    }))
    .filter((option) =>
      option.label
        .normalize('NFC')
        .toLocaleLowerCase()
        .includes(normalizedQuery),
    );
  return {
    ...state,
    options,
    hasMore: state.cursor !== null,
    filterIsPartial: state.cursor !== null,
    setQuery: (query: string) => update((previous) => ({ ...previous, query })),
    loadMore: () =>
      state.cursor && !scope.active ? load(state.cursor) : Promise.resolve(),
    retry: () => load(state.loaded && state.cursor ? state.cursor : undefined),
    refresh: () => load(),
  };
}

type Context = {
  serverId: string;
  channelId: string;
  kind: MentionOptionKind;
  reader: MentionOptionsReader;
  profiles?: ProfileNamesReader | ProfileSummariesReader;
  scope: { active?: AbortController; generation: number };
  valid: (controller?: AbortController) => boolean;
  update: (change: (state: State) => State) => void;
};

async function loadPage(context: Context, cursor?: string) {
  const { scope, update, profiles } = context;
  if (!context.valid() || scope.active) return;
  scope.generation++;
  const controller = new AbortController();
  scope.active = controller;
  update((previous) => ({
    ...(cursor ? previous : empty()),
    query: previous.query,
    loading: true,
  }));
  try {
    const page = await context.reader({
      serverId: context.serverId,
      channelId: context.channelId,
      kind: context.kind,
      limit: 50,
      cursor,
      signal: controller.signal,
    });
    let names: ReadonlyMap<string, string> = new Map();
    let namesUnavailable = false;
    if (profiles && context.kind === 'user') {
      try {
        const raw = await profiles(
          page.options.map((option) => option.targetId),
          controller.signal,
        );
        names = new Map(
          [...raw.entries()].map(([id, val]) => [
            id,
            typeof val === 'string' ? val : val.displayName,
          ]),
        );
      } catch {
        namesUnavailable = true;
      }
    }
    if (!context.valid(controller)) return;
    update((previous) => ({
      ...previous,
      options: [
        ...new Map(
          [...(cursor ? previous.options : []), ...page.options].map(
            (option) => [mentionKey(option), option],
          ),
        ).values(),
      ].filter(() => context.kind !== 'role' || page.canMentionEveryone),
      names: new Map([...(cursor ? previous.names : []), ...names]),
      namesUnavailable,
      loaded: true,
      loading: false,
      cursor: page.nextCursor,
      canMentionEveryone: page.canMentionEveryone,
    }));
  } catch (failure) {
    if (!context.valid(controller)) return;
    const error =
      failure instanceof MentionOptionsError
        ? failure
        : new MentionOptionsError('unavailable');
    update((previous) => ({
      ...(error.code === 'unavailable' ? previous : empty()),
      loading: false,
      error,
    }));
  } finally {
    if (scope.active === controller) scope.active = undefined;
  }
}
