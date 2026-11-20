import { useLiveEvent, useLiveResync } from '../live/LiveGatewayProvider';
import type { LiveDispatch } from '../live/liveGateway';
import {
  validCounter,
  validUuid,
} from '../notifications/gatewayUnreadLiveProtocol';
import { parseLiveRole } from './gatewayRolesAdapter';
import { mergeRoleCatalog, type ServerRole } from './roles';
import type { RoleCatalogState, ScopedUpdate } from './roleHookSupport';

/**
 * Keep a loaded role catalog current from Servers' live events, without an
 * HTTP read. Servers builds each payload from the same role object its HTTP
 * endpoints return, so a payload that fails the HTTP checks is not trusted and
 * the catalog is re-read instead. Events also carry the server's new access
 * revision, which later role commands must present.
 */
export type LiveRoleOutcome<S> = S | 'reload';

function sorted(roles: readonly ServerRole[]): readonly ServerRole[] {
  return mergeRoleCatalog(roles);
}

function withRevision<S extends RoleCatalogState>(
  state: S,
  data: Readonly<Record<string, unknown>>,
): LiveRoleOutcome<S> {
  if (data.access_version === undefined) return state;
  if (!validCounter(data.access_version)) return 'reload';
  return { ...state, accessVersion: data.access_version };
}

function reorder<S extends RoleCatalogState>(
  state: S,
  value: unknown,
): LiveRoleOutcome<S> {
  // Positions of roles on unread pages are unknown, so a partial list cannot
  // be reordered locally.
  if (!Array.isArray(value) || state.nextCursor !== null) return 'reload';
  const moved = new Map<string, { position: number; version: number }>();
  for (const entry of value as unknown[]) {
    const item = entry as Record<string, unknown> | null;
    if (
      !item ||
      !validUuid(item.id) ||
      !Number.isSafeInteger(item.hierarchy_position) ||
      (item.hierarchy_position as number) < 0 ||
      !Number.isSafeInteger(item.version) ||
      (item.version as number) < 1
    )
      return 'reload';
    moved.set(item.id, {
      position: item.hierarchy_position as number,
      version: item.version as number,
    });
  }
  const roles = state.roles.map((role) => {
    const next = moved.get(role.id);
    return next
      ? { ...role, hierarchyPosition: next.position, version: next.version }
      : role;
  });
  return { ...state, roles: sorted(roles) };
}

/** Apply one event to a catalog, or ask for a re-read when it cannot be trusted. */
export function applyLiveRoleEvent<S extends RoleCatalogState>(
  state: S,
  dispatch: LiveDispatch,
  serverId: string,
): LiveRoleOutcome<S> {
  if (dispatch.serverId !== serverId || !state.loaded) return state;
  const data = dispatch.data;
  if (
    dispatch.event === 'server.role.created' ||
    dispatch.event === 'server.role.updated'
  ) {
    const role = parseLiveRole(data.role, serverId);
    if (!role) return 'reload';
    const known = state.roles.some((item) => item.id === role.id);
    // A new role sorts last, so it belongs only to a fully loaded catalog;
    // with pages still unread it arrives with the page that contains it.
    if (!known && state.nextCursor !== null) return withRevision(state, data);
    const roles = sorted([
      ...state.roles.filter((item) => item.id !== role.id),
      role,
    ]);
    return withRevision({ ...state, roles }, data);
  }
  if (dispatch.event === 'server.role.deleted') {
    if (!validUuid(data.role_id)) return 'reload';
    const roles = state.roles.filter((item) => item.id !== data.role_id);
    return withRevision({ ...state, roles }, data);
  }
  if (dispatch.event === 'server.role.reordered') {
    const next = reorder(state, data.roles);
    return next === 'reload' ? next : withRevision(next, data);
  }
  if (dispatch.event === 'server.default_role.selected') {
    if (!validUuid(data.role_id)) return 'reload';
    const roles = state.roles.map((role) =>
      role.isDefault === (role.id === data.role_id)
        ? role
        : { ...role, isDefault: role.id === data.role_id },
    );
    return { ...state, roles };
  }
  return state;
}

/** Subscribe one catalog to every role event and to resync requests. */
export function useLiveRoleCatalog<S extends RoleCatalogState>(
  serverId: string,
  state: S,
  update: ScopedUpdate<S>,
  reload: () => void,
): void {
  const apply = (dispatch: LiveDispatch) => {
    // React applies the updater later, so the re-read decision is taken here
    // from the rendered catalog; the updater repeats the reduction on the
    // freshest state and keeps it untouched when that also asks for a re-read.
    if (applyLiveRoleEvent(state, dispatch, serverId) === 'reload') {
      reload();
      return;
    }
    update(state.version, (previous) => {
      const next = applyLiveRoleEvent(previous, dispatch, serverId);
      return next === 'reload' ? previous : next;
    });
  };
  useLiveEvent('server.role.created', apply);
  useLiveEvent('server.role.updated', apply);
  useLiveEvent('server.role.deleted', apply);
  useLiveEvent('server.role.reordered', apply);
  useLiveEvent('server.default_role.selected', apply);
  useLiveResync((resync) => {
    if (!resync.serverId || resync.serverId === serverId) reload();
  });
}
