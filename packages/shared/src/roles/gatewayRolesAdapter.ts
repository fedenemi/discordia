import { getActiveSession } from '../auth/activeSession';
import type { ReplaceChannelRoleOverrides } from './channelRoleOverrides';
import {
  ROLE_PERMISSION_READ_VALUES,
  RoleError,
  validateRolePermissions,
  validateRoleName,
  type DeleteRoleInput,
  type RoleMember,
  type RoleMemberPage,
  type RoleMembersAdapter,
  type RolePage,
  type RolePermission,
  type ReplaceRolePermissionsInput,
  type ReorderRoleInput,
  type ReorderRoleResult,
  type RolesAdapter,
  type SelectDefaultRoleInput,
  type ServerRole,
} from './roles';
import {
  compareAccessVersions,
  isAccessVersion,
  type MemberRoleChangeResult,
  type MemberRolePage,
  type MemberRolesAdapter,
  type ServerMemberPage,
} from './memberRoles';
import {
  parseMemberRoleChangeResult,
  parseMemberRolePage,
  parseServerMemberPage,
} from './memberRolesGatewayParsing';

const PAGE_SIZE = 50;
const REQUEST_TIMEOUT_MS = 15_000;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

type SessionIdentity = Readonly<{ userId: string; sessionId: string }>;
type AbortCause = 'caller' | 'deadline';

type RequestWindow = Readonly<{
  signal: AbortSignal;
  race<T>(request: Promise<T>): Promise<T>;
  abortCause(): AbortCause | undefined;
  observeStatus(status: number): void;
  responseStatus(): number | undefined;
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
  return ROLE_PERMISSION_READ_VALUES.includes(value as RolePermission);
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

/** Read a role pushed by a live event with the same checks as an HTTP row.
 * A payload that fails them is not trusted: the caller re-reads the catalog.
 */
export function parseLiveRole(
  value: unknown,
  serverId: string,
): ServerRole | undefined {
  try {
    return parseRole(value, serverId);
  } catch {
    return undefined;
  }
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
    !isAccessVersion(value.access_version) ||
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
  return {
    roles,
    accessVersion: value.access_version,
    nextCursor: value.next_cursor,
  };
}

/** Validate the complete public acknowledgement. A malformed success remains
 * uncertain because Servers may already have committed the permutation. */
function parseReorderResult(
  value: unknown,
  serverId: string,
  input: ReorderRoleInput,
): ReorderRoleResult {
  try {
    if (!isRecord(value) || !isAccessVersion(value.access_version)) {
      throw new RoleError('reorder_uncertain');
    }
    const role = parseRole(value.role, serverId);
    if (
      role.id !== input.roleId ||
      role.hierarchyPosition < 1 ||
      compareAccessVersions(value.access_version, input.accessVersion) < 0
    ) {
      throw new RoleError('reorder_uncertain');
    }
    return { role, accessVersion: value.access_version };
  } catch {
    throw new RoleError('reorder_uncertain');
  }
}

/** Project only public membership and user references. Membership IDs, rather
 * than user IDs, identify assignment incarnations and provide the cursor.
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

type RequestMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
type RequestPurpose =
  | 'catalog'
  | 'members'
  | 'memberList'
  | 'memberRoles'
  | 'memberRoleMutation'
  | 'create'
  | 'defaultRoleSelection'
  | 'permissionReplacement'
  | 'roleReorder'
  | 'channelOverrideRead'
  | 'channelOverrideReplacement'
  | 'delete';

function roleSuccessStatus(purpose: RequestPurpose): number {
  return purpose === 'create' ? 201 : purpose === 'delete' ? 204 : 200;
}

function roleRead(purpose: RequestPurpose): boolean {
  return [
    'catalog',
    'members',
    'memberList',
    'memberRoles',
    'channelOverrideRead',
  ].includes(purpose);
}

function responseError(
  status: number,
  purpose: RequestPurpose,
  hasCursor: boolean,
): RoleError {
  if (status === 401) return new RoleError('session_expired');
  if (status === 403) return new RoleError('forbidden');
  if (status === 404) return new RoleError('unavailable');
  if (
    status === 409 &&
    (purpose === 'memberList' ||
      purpose === 'memberRoles' ||
      purpose === 'roleReorder')
  ) {
    return new RoleError('version_conflict');
  }
  if (status === 422) {
    if (purpose === 'defaultRoleSelection')
      return new RoleError('invalid_selection');
    return new RoleError(
      roleRead(purpose) && hasCursor ? 'invalid_cursor' : 'invalid_input',
    );
  }
  if (status === 429) return new RoleError('service_unavailable');
  if (roleRead(purpose) && status >= 500 && status < 600)
    return new RoleError('service_unavailable');
  // A write can commit before an unclassified response arrives. Its safe
  // recovery differs from a retryable read and must never replay automatically.
  if (purpose === 'create') return new RoleError('creation_uncertain');
  if (purpose === 'defaultRoleSelection')
    return new RoleError('default_selection_uncertain');
  if (
    purpose === 'permissionReplacement' ||
    purpose === 'channelOverrideReplacement'
  )
    return new RoleError('update_uncertain');
  if (purpose === 'delete') return new RoleError('deletion_uncertain');
  if (purpose === 'memberRoleMutation')
    return new RoleError('assignment_uncertain');
  if (purpose === 'roleReorder') return new RoleError('reorder_uncertain');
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

/** Bound the complete request window, including JSON error details, with the
 * caller's cancellation and a 15-second deadline. Fetch implementations may
 * ignore AbortSignal, so the explicit race also releases the hook's lock.
 */
function openRequestWindow(callerSignal: AbortSignal): RequestWindow {
  const controller = new AbortController();
  let cause: AbortCause | undefined;
  let responseStatus: number | undefined;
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
    observeStatus: (status) => {
      responseStatus = status;
    },
    responseStatus: () => responseStatus,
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
  purpose: RequestPurpose;
  method: RequestMethod;
  signal: AbortSignal;
  body?:
    | Readonly<{ name: string }>
    | Readonly<{ role_id: string }>
    | Readonly<{ version: number }>
    | Readonly<{
        role_id: string;
        before_role_id: string | null;
        access_version: string;
      }>
    | ReplaceRolePermissionsInput
    | ReplaceChannelRoleOverrides;
  hasCursor?: boolean;
}>;

/** Keep the public Gateway request authenticated and uncached. Mutation bodies
 * contain only fields from their versioned role command contract.
 */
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

/** @internal Execute one authenticated Gateway request for the role adapters.
 * A changed login retires the response after headers or body parsing; token renewal keeps the logical
 * (userId, sessionId) identity valid and the next request reads its new token.
 * The shared 15-second window covers fetch and JSON parsing. Mutations are
 * sent once: cancellation or a lost response can follow a Servers commit,
 * and none of these operations has a retry key that proves ownership. An
 * uncertain permission replacement requires a fresh resource read and review
 * before another edit.
 */
export async function requestRoleGateway(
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

/** Accept only the operation's one authoritative success status. A DELETE
 * acknowledges from an empty 204 without reading a body; its conflict detail
 * is read inside the same deadline and only the two approved strings survive.
 */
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
  window.observeStatus(response.status);
  const expectedStatus = roleSuccessStatus(operation.purpose);
  if (response.status !== expectedStatus) {
    if (
      (operation.purpose === 'permissionReplacement' ||
        operation.purpose === 'channelOverrideReplacement') &&
      response.status === 409
    ) {
      await readPermissionConflict(
        response,
        identity,
        operation.purpose === 'channelOverrideReplacement',
      );
    }
    if (operation.purpose === 'delete' && response.status === 409) {
      await readDeleteConflict(response, identity);
    }
    throw responseError(
      response.status,
      operation.purpose,
      operation.hasCursor ?? false,
    );
  }
  if (operation.purpose === 'delete') return undefined;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new RoleError(
      uncertainCode(operation.purpose) ?? 'unexpected_response',
    );
  }
  requireSessionIdentity(identity);
  return body;
}

/** Read only the published conflict selectors for this permission resource.
 * A malformed or stalled error body cannot change the observed 409 into an uncertain write,
 * and no upstream detail is retained in presentation feedback.
 */
async function readPermissionConflict(
  response: Response,
  identity: SessionIdentity,
  channelOverride = false,
): Promise<never> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    requireSessionIdentity(identity);
    throw new RoleError('conflict');
  }
  requireSessionIdentity(identity);
  if (!isRecord(body) || typeof body.detail !== 'string') {
    throw new RoleError('conflict');
  }
  if (
    body.detail ===
    (channelOverride
      ? 'Channel permissions version conflict'
      : 'Role version conflict')
  ) {
    throw new RoleError('version_conflict');
  }
  if (
    !channelOverride &&
    body.detail === 'Cannot remove your own administrator permission'
  ) {
    throw new RoleError('own_administrator_removal');
  }
  throw new RoleError('conflict');
}

async function readDeleteConflict(
  response: Response,
  identity: SessionIdentity,
): Promise<never> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    requireSessionIdentity(identity);
    throw new RoleError('deletion_uncertain');
  }
  requireSessionIdentity(identity);
  if (isRecord(body) && body.detail === 'Default role cannot be deleted') {
    throw new RoleError('default_role');
  }
  if (isRecord(body) && body.detail === 'Role version conflict') {
    throw new RoleError('version_conflict');
  }
  throw new RoleError('deletion_uncertain');
}

/** Keep transport failures safe while preserving uncertainty for dispatched
 * mutations. The dispatch marker distinguishes caller cancellation before the
 * request starts from cancellation after Servers may have committed it.
 */
function throwRequestFailure(
  error: unknown,
  operation: Request,
  identity: SessionIdentity,
  window: RequestWindow,
): never {
  const uncertain = uncertainCode(operation.purpose);
  if (!hasSession(identity)) throw new RoleError('session_expired');
  if (error instanceof RoleError) throw error;
  if (
    (operation.purpose === 'permissionReplacement' ||
      operation.purpose === 'channelOverrideReplacement') &&
    window.responseStatus() === 409
  )
    throw new RoleError('conflict');
  const status = window.responseStatus();
  const expectedStatus = roleSuccessStatus(operation.purpose);
  if (status !== undefined && status !== expectedStatus && status !== 409) {
    throw responseError(
      status,
      operation.purpose,
      operation.hasCursor ?? false,
    );
  }
  if (window.abortCause() === 'caller') {
    throw new RoleError(
      uncertain && window.wasDispatched() ? uncertain : 'cancelled',
    );
  }
  if (window.abortCause() === 'deadline') {
    throw new RoleError(uncertain ?? 'network_error');
  }
  throw new RoleError(uncertain ?? 'network_error');
}

function uncertainCode(purpose: RequestPurpose): RoleError['code'] | undefined {
  if (purpose === 'create') return 'creation_uncertain';
  if (purpose === 'defaultRoleSelection') return 'default_selection_uncertain';
  if (
    purpose === 'permissionReplacement' ||
    purpose === 'channelOverrideReplacement'
  )
    return 'update_uncertain';
  if (purpose === 'delete') return 'deletion_uncertain';
  if (purpose === 'memberRoleMutation') return 'assignment_uncertain';
  if (purpose === 'roleReorder') return 'reorder_uncertain';
  return undefined;
}

/** Send a complete versioned replacement through Gateway. The response is
 * accepted only when it confirms this role, server, grant set, and a safe
 * revision at least as new as the request. A stalled 200 is uncertain; a
 * received 409 is a known rejection even if its private detail cannot be read.
 */
async function replaceRolePermissions(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  roleId: string,
  input: ReplaceRolePermissionsInput,
  signal: AbortSignal,
): Promise<ServerRole> {
  if (signal.aborted) throw new RoleError('cancelled');
  const validation = validateRolePermissions(input);
  if (!validation.input) throw new RoleError('invalid_input');
  const replacement = validation.input;
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles/${encodeURIComponent(roleId)}/permissions`,
    purpose: 'permissionReplacement',
    method: 'PUT',
    signal,
    body: replacement,
  });
  try {
    const role = parseRole(value, serverId);
    if (
      role.id !== roleId ||
      role.version < replacement.version ||
      role.permissions.length !== replacement.permissions.length ||
      role.permissions.some(
        (permission, index) => permission !== replacement.permissions[index],
      )
    ) {
      throw new RoleError('update_uncertain');
    }
    return role;
  } catch {
    throw new RoleError('update_uncertain');
  }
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
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles/${encodeURIComponent(roleId)}/members?limit=${PAGE_SIZE}${continuation}`,
    purpose: 'members',
    method: 'GET',
    signal,
    hasCursor: cursor !== null,
  });
  return parseRoleMemberPage(value, cursor);
}

/** Keep default-role selection on its distinct, validated Gateway operation. */
async function selectDefaultRoleOperation(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  input: SelectDefaultRoleInput,
  signal: AbortSignal,
): Promise<ServerRole> {
  if (signal.aborted) throw new RoleError('cancelled');
  if (!isRecord(input) || !isCanonicalUuid(input.roleId)) {
    throw new RoleError('invalid_selection');
  }
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/default-role`,
    purpose: 'defaultRoleSelection',
    method: 'PUT',
    signal,
    body: { role_id: input.roleId },
  });
  return parseSelectedDefaultRole(value, serverId, input.roleId);
}

async function reorderRole(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  input: ReorderRoleInput,
  signal: AbortSignal,
): Promise<ReorderRoleResult> {
  if (signal.aborted) throw new RoleError('cancelled');
  if (
    !isRecord(input) ||
    !isCanonicalUuid(input.roleId) ||
    !(input.beforeRoleId === null || isCanonicalUuid(input.beforeRoleId)) ||
    input.beforeRoleId === input.roleId ||
    !isAccessVersion(input.accessVersion)
  ) {
    throw new RoleError('invalid_input');
  }
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles/order`,
    purpose: 'roleReorder',
    method: 'PUT',
    signal,
    body: {
      role_id: input.roleId,
      before_role_id: input.beforeRoleId,
      access_version: input.accessVersion,
    },
  });
  return parseReorderResult(value, serverId, input);
}

async function deleteRole(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  input: DeleteRoleInput,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw new RoleError('cancelled');
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new RoleError('invalid_input');
  }
  await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/roles/${encodeURIComponent(input.roleId)}`,
    purpose: 'delete',
    method: 'DELETE',
    signal,
    body: { version: input.version },
  });
}

async function listServerMembers(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<ServerMemberPage> {
  const continuation =
    cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/members?limit=${PAGE_SIZE}${continuation}`,
    purpose: 'memberList',
    method: 'GET',
    signal,
    hasCursor: cursor !== null,
  });
  return parseServerMemberPage(value, serverId);
}

async function readMemberRoleAssignments(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  membershipId: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<MemberRolePage> {
  const continuation =
    cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}/roles?limit=${PAGE_SIZE}${continuation}`,
    purpose: 'memberRoles',
    method: 'GET',
    signal,
    hasCursor: cursor !== null,
  });
  return parseMemberRolePage(value, serverId, membershipId);
}

/** A malformed success acknowledgement is uncertain because the bodyless pair write may already have committed. */
async function changeMemberRole(
  fetcher: typeof fetch,
  base: string,
  serverId: string,
  membershipId: string,
  roleId: string,
  assigned: boolean,
  signal: AbortSignal,
): Promise<MemberRoleChangeResult> {
  if (signal.aborted) throw new RoleError('cancelled');
  const value = await requestRoleGateway(fetcher, base, {
    path: `/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}/roles/${encodeURIComponent(roleId)}`,
    purpose: 'memberRoleMutation',
    method: assigned ? 'PUT' : 'DELETE',
    signal,
  });
  try {
    return parseMemberRoleChangeResult(
      value,
      serverId,
      membershipId,
      roleId,
      assigned,
    );
  } catch {
    throw new RoleError('assignment_uncertain');
  }
}

type RoleMutationOperations = Pick<
  RolesAdapter,
  'create' | 'selectDefault' | 'replacePermissions' | 'reorder' | 'delete'
>;
type MemberListOperation = RoleMembersAdapter['listMembers'] &
  MemberRolesAdapter['listMembers'];
type MemberOperations = Readonly<{
  listMembers: RoleMembersAdapter['listMembers'] &
    MemberRolesAdapter['listMembers'];
  readMemberRoles: MemberRolesAdapter['readMemberRoles'];
  assignRole: MemberRolesAdapter['assignRole'];
  removeRole: MemberRolesAdapter['removeRole'];
}>;

function createRoleCatalogOperations(
  fetcher: typeof fetch,
  base: string,
): Pick<RolesAdapter, 'list'> {
  return {
    async list(serverId, cursor, signal) {
      const continuation =
        cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const value = await requestRoleGateway(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/roles?limit=${PAGE_SIZE}${continuation}`,
        purpose: 'catalog',
        method: 'GET',
        signal,
        hasCursor: cursor !== null,
      });
      return parsePage(value, serverId);
    },
  };
}

function createRoleMutationOperations(
  fetcher: typeof fetch,
  base: string,
): RoleMutationOperations {
  return {
    async create(serverId, input, signal) {
      if (signal.aborted) throw new RoleError('cancelled');
      const validation = validateRoleName(input.name);
      if (!validation.input) throw new RoleError('invalid_input');
      const value = await requestRoleGateway(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/roles`,
        purpose: 'create',
        method: 'POST',
        signal,
        body: { name: validation.input.name },
      });
      try {
        return parseRole(value, serverId);
      } catch {
        throw new RoleError('creation_uncertain');
      }
    },
    selectDefault: (serverId, input, signal) =>
      selectDefaultRoleOperation(fetcher, base, serverId, input, signal),
    replacePermissions: (serverId, roleId, input, signal) =>
      replaceRolePermissions(fetcher, base, serverId, roleId, input, signal),
    reorder: (serverId, input, signal) =>
      reorderRole(fetcher, base, serverId, input, signal),
    delete: (serverId, input, signal) =>
      deleteRole(fetcher, base, serverId, input, signal),
  };
}

function createMemberListOperation(
  fetcher: typeof fetch,
  base: string,
): MemberListOperation {
  const listMembers = (
    serverId: string,
    cursorOrRoleId: string | null,
    signalOrCursor: AbortSignal | string | null,
    roleMembersSignal?: AbortSignal,
  ) => {
    if (roleMembersSignal) {
      return listRoleMembers(
        fetcher,
        base,
        serverId,
        cursorOrRoleId as string,
        signalOrCursor as string | null,
        roleMembersSignal,
      );
    }
    return listServerMembers(
      fetcher,
      base,
      serverId,
      cursorOrRoleId,
      signalOrCursor as AbortSignal,
    );
  };
  return listMembers as MemberListOperation;
}

function createMemberOperations(
  fetcher: typeof fetch,
  base: string,
): MemberOperations {
  return {
    listMembers: createMemberListOperation(
      fetcher,
      base,
    ) as MemberOperations['listMembers'],
    readMemberRoles: (serverId, membershipId, cursor, signal) =>
      readMemberRoleAssignments(
        fetcher,
        base,
        serverId,
        membershipId,
        cursor,
        signal,
      ),
    assignRole: (serverId, membershipId, roleId, signal) =>
      changeMemberRole(
        fetcher,
        base,
        serverId,
        membershipId,
        roleId,
        true,
        signal,
      ),
    removeRole: (serverId, membershipId, roleId, signal) =>
      changeMemberRole(
        fetcher,
        base,
        serverId,
        membershipId,
        roleId,
        false,
        signal,
      ),
  };
}

/** Build role adapters for the public Gateway. The caller supplies the
 * existing Gateway origin; requests use the in-memory session and never send
 * identity headers or a direct Servers address. Member pages are separate
 * authorized observations, not a snapshot or an access lease.
 */
export function createGatewayRolesAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: Readonly<{ apiBaseUrl: string; fetch?: typeof fetch }>): RolesAdapter &
  RoleMembersAdapter &
  MemberRolesAdapter {
  const base = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/servers`;
  return {
    ...createRoleCatalogOperations(fetcher, base),
    ...createRoleMutationOperations(fetcher, base),
    ...createMemberOperations(fetcher, base),
  };
}
