import { getActiveSession } from '../auth/activeSession';
import {
  RoleError,
  validateRoleName,
  type RoleMember,
  type RoleMemberPage,
  type RoleMembersAdapter,
  type RolePage,
  type RolePermission,
  type RolesAdapter,
  type ServerRole,
} from './roles';

const PAGE_SIZE = 50;
const REQUEST_TIMEOUT_MS = 15_000;
const rolePermissions: readonly RolePermission[] = [
  'administrator',
  'ban_members',
  'connect_voice',
  'create_invites',
  'manage_channels',
  'manage_messages',
  'manage_roles',
  'send_messages',
  'speak',
  'view_channels',
];
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

type SessionIdentity = Readonly<{ userId: string; sessionId: string }>;
type AbortCause = 'caller' | 'deadline';

type RequestWindow = Readonly<{
  signal: AbortSignal;
  race<T>(request: Promise<T>): Promise<T>;
  abortCause(): AbortCause | undefined;
  markDispatched(): void;
  wasDispatched(): boolean;
  close(): void;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function isNormalizedRoleName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const validation = validateRoleName(value);
  return validation.input?.name === value;
}

function isPermission(value: unknown): value is RolePermission {
  return rolePermissions.includes(value as RolePermission);
}

function invalidResponse(): never {
  throw new RoleError('unexpected_response');
}

function isValidPermissions(value: unknown): value is RolePermission[] {
  if (!Array.isArray(value) || !value.every(isPermission)) return false;
  return value.every(
    (permission, index) =>
      value.indexOf(permission) === index &&
      (index === 0 || value[index - 1] < permission),
  );
}

/** Project only the seven public role fields and reject any value that would
 * make a client invent authority, server scope, or ordering the service did
 * not return. JSON integers outside JavaScript's safe range cannot be retained
 * without rounding, so they are rejected rather than silently changed.
 */
function parseRole(value: unknown, serverId: string): ServerRole {
  if (
    !isRecord(value) ||
    !isCanonicalUuid(value.id) ||
    !isCanonicalUuid(value.server_id) ||
    value.server_id !== serverId ||
    !isNormalizedRoleName(value.name) ||
    !isValidPermissions(value.permissions) ||
    !Number.isSafeInteger(value.hierarchy_position) ||
    (value.hierarchy_position as number) < 0 ||
    !Number.isSafeInteger(value.version) ||
    (value.version as number) < 1 ||
    typeof value.is_default !== 'boolean'
  ) {
    return invalidResponse();
  }
  return {
    id: value.id,
    serverId,
    name: value.name,
    permissions: [...value.permissions],
    hierarchyPosition: value.hierarchy_position as number,
    version: value.version as number,
    isDefault: value.is_default,
  };
}

/** Verify a successful selection response against the requested role and the
 * adapter's public projection; malformed success leaves the mutation uncertain.
 */
function parseSelectedDefaultRole(
  value: unknown,
  serverId: string,
  requestedRoleId: string,
): ServerRole {
  try {
    const role = parseRole(value, serverId);
    if (role.id !== requestedRoleId || !role.isDefault) {
      throw new RoleError('unexpected_response');
    }
    return role;
  } catch {
    throw new RoleError('default_selection_uncertain');
  }
}

function compareRoles(left: ServerRole, right: ServerRole): number {
  if (left.hierarchyPosition !== right.hierarchyPosition) {
    return left.hierarchyPosition - right.hierarchyPosition;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function parsePage(value: unknown, serverId: string): RolePage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.roles) ||
    value.roles.length > PAGE_SIZE ||
    !(value.next_cursor === null || isCanonicalUuid(value.next_cursor))
  ) {
    return invalidResponse();
  }
  const roles = value.roles.map((role) => parseRole(role, serverId));
  if (new Set(roles.map((role) => role.id)).size !== roles.length) {
    return invalidResponse();
  }
  if (
    roles.some(
      (role, index) => index > 0 && compareRoles(roles[index - 1], role) > 0,
    )
  ) {
    return invalidResponse();
  }
  if (value.next_cursor !== null && value.next_cursor !== roles.at(-1)?.id) {
    return invalidResponse();
  }
  return { roles, nextCursor: value.next_cursor };
}

/** Validate Servers' membership-ordered page and retain only the two public
 * references. Membership IDs distinguish leave-and-rejoin incarnations; user
 * IDs are not unique within the stream, and extra response data must never
 * become profile or authorization claims in Shared state.
 */
function parseRoleMemberPage(
  value: unknown,
  requestedCursor: string | null,
): RoleMemberPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.members) ||
    value.members.length > PAGE_SIZE ||
    !(value.next_cursor === null || isCanonicalUuid(value.next_cursor))
  ) {
    return invalidResponse();
  }
  const members: RoleMember[] = value.members.map((member) => {
    if (
      !isRecord(member) ||
      !isCanonicalUuid(member.membership_id) ||
      !isCanonicalUuid(member.user_id)
    ) {
      return invalidResponse();
    }
    return {
      membershipId: member.membership_id,
      userId: member.user_id,
    };
  });
  if (
    new Set(members.map((member) => member.membershipId)).size !==
      members.length ||
    members.some(
      (member, index) =>
        index > 0 && members[index - 1].membershipId >= member.membershipId,
    ) ||
    (requestedCursor !== null &&
      members.some((member) => member.membershipId <= requestedCursor)) ||
    (value.next_cursor !== null &&
      value.next_cursor !== members.at(-1)?.membershipId)
  ) {
    return invalidResponse();
  }
  return { members, nextCursor: value.next_cursor };
}

type RequestMethod = 'GET' | 'POST' | 'PUT';

function responseError(
  status: number,
  method: RequestMethod,
  hasCursor: boolean,
): RoleError {
  if (status === 401) return new RoleError('session_expired');
  if (status === 403) return new RoleError('forbidden');
  if (status === 404) return new RoleError('unavailable');
  if (status === 422)
    return new RoleError(
      method === 'PUT'
        ? 'invalid_selection'
        : hasCursor
          ? 'invalid_cursor'
          : 'invalid_input',
    );
  if (status === 429) return new RoleError('service_unavailable');
  if (method === 'GET' && status >= 500 && status < 600)
    return new RoleError('service_unavailable');
  if (method === 'POST') return new RoleError('creation_uncertain');
  if (method === 'PUT') return new RoleError('default_selection_uncertain');
  return new RoleError('unexpected_response');
}

function hasSession(identity: SessionIdentity): boolean {
  const session = getActiveSession();
  return Boolean(
    session &&
    session.identity.userId === identity.userId &&
    session.identity.sessionId === identity.sessionId,
  );
}

function requireSessionIdentity(identity: SessionIdentity): void {
  if (!hasSession(identity)) throw new RoleError('session_expired');
}

/** Race fetch and JSON reading against both caller cancellation and the deadline.
 * Fetch implementations are allowed to ignore AbortSignal, so aborting alone
 * would leave a hook waiting forever and its operation lock held indefinitely.
 */
function openRequestWindow(callerSignal: AbortSignal): RequestWindow {
  const controller = new AbortController();
  let cause: AbortCause | undefined;
  let dispatched = false;
  let rejectAborted!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  const abort = (reason: AbortCause) => {
    if (cause) return;
    cause = reason;
    controller.abort();
    rejectAborted(new Error('Role request aborted'));
  };
  const cancelFromCaller = () => abort('caller');
  callerSignal.addEventListener('abort', cancelFromCaller, { once: true });
  if (callerSignal.aborted) cancelFromCaller();
  const timeout = setTimeout(() => abort('deadline'), REQUEST_TIMEOUT_MS);
  return {
    signal: controller.signal,
    race: <T>(request: Promise<T>): Promise<T> =>
      Promise.race([request, aborted]),
    abortCause: () => cause,
    markDispatched: () => {
      dispatched = true;
    },
    wasDispatched: () => dispatched,
    close: () => {
      clearTimeout(timeout);
      callerSignal.removeEventListener('abort', cancelFromCaller);
    },
  };
}

type Request = Readonly<{
  path: string;
  method: RequestMethod;
  signal: AbortSignal;
  body?: Readonly<{ name: string } | { role_id: string }>;
  hasCursor?: boolean;
}>;

function requestInit(
  method: RequestMethod,
  signal: AbortSignal,
  accessToken: string,
  body?: Request['body'],
): RequestInit {
  return {
    method,
    signal,
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  };
}

/** Execute one authenticated Gateway request. A changed login retires the
 * response after headers or body parsing; token renewal keeps the logical
 * (userId, sessionId) identity valid and the next request reads its new token.
 * Role creation and default selection are each sent once: without a request ID,
 * timeout, cancellation, or a lost response may follow a Servers commit.
 */
async function request(
  fetcher: typeof fetch,
  baseUrl: string,
  operation: Request,
): Promise<unknown> {
  if (operation.signal.aborted) throw new RoleError('cancelled');
  const session = getActiveSession();
  if (!session) throw new RoleError('session_expired');
  const identity = session.identity;
  const window = openRequestWindow(operation.signal);
  try {
    return await window.race(
      sendRequest(
        fetcher,
        baseUrl,
        operation,
        session.accessToken,
        identity,
        window,
      ),
    );
  } catch (error) {
    throwRequestFailure(error, operation, identity, window);
  } finally {
    window.close();
  }
}

async function sendRequest(
  fetcher: typeof fetch,
  baseUrl: string,
  operation: Request,
  accessToken: string,
  identity: SessionIdentity,
  window: RequestWindow,
): Promise<unknown> {
  if (window.abortCause() === 'caller') throw new RoleError('cancelled');
  window.markDispatched();
  const response = await fetcher(
    baseUrl + operation.path,
    requestInit(operation.method, window.signal, accessToken, operation.body),
  );
  requireSessionIdentity(identity);
  const expectedStatus = operation.method === 'POST' ? 201 : 200;
  if (response.status !== expectedStatus) {
    throw responseError(
      response.status,
      operation.method,
      operation.hasCursor ?? false,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new RoleError(
      uncertainCode(operation.method) ?? 'unexpected_response',
    );
  }
  requireSessionIdentity(identity);
  return body;
}

function throwRequestFailure(
  error: unknown,
  operation: Request,
  identity: SessionIdentity,
  window: RequestWindow,
): never {
  const uncertain = uncertainCode(operation.method);
  if (!hasSession(identity)) throw new RoleError('session_expired');
  if (window.abortCause() === 'caller') {
    throw new RoleError(
      uncertain && window.wasDispatched() ? uncertain : 'cancelled',
    );
  }
  if (window.abortCause() === 'deadline') {
    throw new RoleError(uncertain ?? 'network_error');
  }
  if (error instanceof RoleError) throw error;
  throw new RoleError(uncertain ?? 'network_error');
}

function uncertainCode(method: RequestMethod): RoleError['code'] | undefined {
  if (method === 'POST') return 'creation_uncertain';
  if (method === 'PUT') return 'default_selection_uncertain';
  return undefined;
}

async function listRoleCatalog(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<RolePage> {
  const continuation =
    cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
  const value = await request(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles?limit=${PAGE_SIZE}${continuation}`,
    method: 'GET',
    signal,
    hasCursor: cursor !== null,
  });
  return parsePage(value, serverId);
}

async function listRoleMembers(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  roleId: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<RoleMemberPage> {
  const continuation =
    cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
  const value = await request(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles/${encodeURIComponent(roleId)}/members?limit=${PAGE_SIZE}${continuation}`,
    method: 'GET',
    signal,
    hasCursor: cursor !== null,
  });
  return parseRoleMemberPage(value, cursor);
}

async function createRole(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  input: Parameters<RolesAdapter['create']>[1],
  signal: AbortSignal,
): Promise<ServerRole> {
  if (signal.aborted) throw new RoleError('cancelled');
  const validation = validateRoleName(input.name);
  if (!validation.input) throw new RoleError('invalid_input');
  const value = await request(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles`,
    method: 'POST',
    signal,
    body: { name: validation.input.name },
  });
  try {
    return parseRole(value, serverId);
  } catch {
    throw new RoleError('creation_uncertain');
  }
}

async function selectDefaultRole(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  input: Parameters<RolesAdapter['selectDefault']>[1],
  signal: AbortSignal,
): Promise<ServerRole> {
  if (signal.aborted) throw new RoleError('cancelled');
  if (!isRecord(input) || !isCanonicalUuid(input.roleId)) {
    throw new RoleError('invalid_selection');
  }
  const value = await request(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/default-role`,
    method: 'PUT',
    signal,
    body: { role_id: input.roleId },
  });
  return parseSelectedDefaultRole(value, serverId, input.roleId);
}

/** Build a role adapter for the public Gateway. The caller supplies the
 * platform's existing Gateway origin; this boundary reads the current in-memory
 * session and never accepts identity headers or a direct Servers address.
 * Member reads project only membership and user references. Their individual
 * pages remain separately authorized observations, not a snapshot or lease.
 */
export function createGatewayRolesAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: Readonly<{ apiBaseUrl: string; fetch?: typeof fetch }>): RolesAdapter &
  RoleMembersAdapter {
  const base = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/servers`;
  return {
    list: listRoleCatalog.bind(undefined, fetcher, base),
    listMembers: listRoleMembers.bind(undefined, fetcher, base),
    create: createRole.bind(undefined, fetcher, base),
    selectDefault: selectDefaultRole.bind(undefined, fetcher, base),
  };
}
