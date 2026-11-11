/** Consume the maintained Servers ban and roster contracts through Gateway.
 * Reads never cache authority. A deadline includes response parsing, and a
 * dispatched write with an unclassified result stays uncertain. Bodies and
 * upstream error text are never used as UI messages or logged here.
 */
import { getActiveSession } from '../auth/activeSession';
import { createGatewayProfileNamesReader } from '../profile/gatewayProfileNames';
import {
  ModerationError,
  validateBanReason,
  type BanCommand,
  type ModerationAdapter,
  type ModerationPage,
  type MemberMute,
  type MuteCommand,
  type ServerBan,
  type ServerBanPage,
} from './moderation';
import {
  moderationAuditActions,
  type ModerationAuditAction,
  type ModerationAuditEntry,
  type ModerationAuditPage,
} from './moderationAudit';
import {
  moderationReportStatuses,
  normalizeModerationReportReason,
  validateModerationReportReason,
  type CreateModerationReportCommand,
  type ModerationReport,
  type ModerationReportPage,
  type ModerationReportStatus,
} from './moderationReports';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));
const exactKeys = (
  value: Record<string, unknown>,
  expected: readonly string[],
) =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key));
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && uuid.test(value);
const isDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value));
const nullableDate = (value: unknown) => value === null || isDate(value);
const nullableUuid = (value: unknown) => value === null || isUuid(value);
const auditActions = new Set<string>(moderationAuditActions);
const auditCursor = /^[A-Za-z0-9_-]{22}$/;

/** Reject an incoherent success instead of presenting client-invented audit facts.
 * Exact fields prevent accidental profile/content exposure. The action determines
 * whether channel/message context is present, and Servers' tuple order remains the
 * only visible order used by clients.
 */
function parseAuditPage(value: unknown, serverId: string): ModerationAuditPage {
  if (
    !record(value) ||
    !exactKeys(value, ['server_id', 'entries', 'next_cursor']) ||
    value.server_id !== serverId ||
    !Array.isArray(value.entries) ||
    value.entries.length > 50 ||
    !(
      value.next_cursor === null ||
      (typeof value.next_cursor === 'string' &&
        auditCursor.test(value.next_cursor))
    )
  )
    throw new ModerationError('service_unavailable');
  const entries = value.entries.map(parseAuditEntry);
  if (
    new Set(entries.map((entry) => entry.id)).size !== entries.length ||
    (value.next_cursor !== null && entries.length === 0) ||
    entries.some(
      (entry, index) =>
        index > 0 && compareAuditEntries(entries[index - 1], entry) <= 0,
    )
  )
    throw new ModerationError('service_unavailable');
  return {
    serverId,
    entries,
    nextCursor: value.next_cursor as string | null,
  };
}

function parseAuditEntry(value: unknown): ModerationAuditEntry {
  const fields = [
    'id',
    'action',
    'actor_user_id',
    'target_user_id',
    'occurred_at',
    'channel_id',
    'message_id',
  ];
  if (
    !record(value) ||
    !exactKeys(value, fields) ||
    !isUuid(value.id) ||
    typeof value.action !== 'string' ||
    !auditActions.has(value.action) ||
    !isUuid(value.actor_user_id) ||
    !isUuid(value.target_user_id) ||
    !isDate(value.occurred_at) ||
    !nullableUuid(value.channel_id) ||
    !nullableUuid(value.message_id)
  )
    throw new ModerationError('service_unavailable');
  const messageAction = value.action === 'message_deleted_by_moderator';
  const messageContext = value.channel_id !== null && value.message_id !== null;
  if (
    messageAction !== messageContext ||
    (value.channel_id === null) !== (value.message_id === null)
  )
    throw new ModerationError('service_unavailable');
  return {
    id: value.id,
    action: value.action as ModerationAuditAction,
    actorUserId: value.actor_user_id,
    targetUserId: value.target_user_id,
    occurredAt: value.occurred_at,
    channelId: value.channel_id as string | null,
    messageId: value.message_id as string | null,
  };
}

function compareAuditEntries(
  left: ModerationAuditEntry,
  right: ModerationAuditEntry,
): number {
  return (
    Date.parse(left.occurredAt) - Date.parse(right.occurredAt) ||
    left.id.localeCompare(right.id)
  );
}

function parsePage(value: unknown, serverId: string): ModerationPage {
  if (
    !record(value) ||
    value.server_id !== serverId ||
    typeof value.access_version !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(value.access_version) ||
    BigInt(value.access_version) > 9223372036854775807n ||
    !Array.isArray(value.members) ||
    value.members.length > 50 ||
    !(
      value.next_cursor === null ||
      (typeof value.next_cursor === 'string' &&
        value.next_cursor.length > 0 &&
        value.next_cursor.length <= 512)
    )
  ) {
    throw new ModerationError('service_unavailable');
  }
  const members = value.members.map((member) => {
    if (
      !record(member) ||
      !isUuid(member.membership_id) ||
      !isUuid(member.user_id) ||
      !(
        member.current_mute === null ||
        (record(member.current_mute) &&
          isUuid(member.current_mute.id) &&
          isDate(member.current_mute.expires_at))
      )
    )
      throw new ModerationError('service_unavailable');
    return {
      membershipId: member.membership_id,
      userId: member.user_id,
      currentMute:
        member.current_mute === null
          ? null
          : {
              id: member.current_mute.id as string,
              expiresAt: member.current_mute.expires_at as string,
            },
    };
  });
  if (
    new Set(members.map((member) => member.membershipId)).size !==
      members.length ||
    new Set(members.map((member) => member.userId)).size !== members.length ||
    (value.next_cursor !== null && members.length === 0)
  )
    throw new ModerationError('service_unavailable');
  return {
    serverId,
    accessVersion: value.access_version,
    members,
    nextCursor: value.next_cursor,
  };
}

function parseMute(
  value: unknown,
  serverId: string,
  membershipId: string,
): MemberMute {
  if (
    !record(value) ||
    !isUuid(value.id) ||
    value.server_id !== serverId ||
    value.membership_id !== membershipId ||
    !isUuid(value.created_by_user_id) ||
    !isUuid(value.request_id) ||
    !(value.reason === null || typeof value.reason === 'string') ||
    !isDate(value.created_at) ||
    !isDate(value.expires_at) ||
    !nullableDate(value.revoked_at) ||
    !nullableUuid(value.revoked_by_user_id) ||
    (value.revoked_at === null) !== (value.revoked_by_user_id === null)
  )
    throw new ModerationError('service_unavailable');
  return {
    id: value.id,
    serverId,
    membershipId,
    actorId: value.created_by_user_id,
    requestId: value.request_id,
    reason: value.reason as string | null,
    createdAt: value.created_at,
    expiresAt: value.expires_at,
    revokedAt: value.revoked_at as string | null,
    revokedBy: value.revoked_by_user_id as string | null,
  };
}

function parseBan(value: unknown, serverId: string, userId: string): ServerBan {
  if (
    !record(value) ||
    !isUuid(value.id) ||
    value.server_id !== serverId ||
    value.user_id !== userId ||
    !isUuid(value.created_by_user_id) ||
    !isUuid(value.request_id) ||
    !(
      value.reason === null ||
      (typeof value.reason === 'string' && !validateBanReason(value.reason))
    ) ||
    !isDate(value.created_at) ||
    !nullableDate(value.revoked_at) ||
    !nullableUuid(value.revoked_by_user_id) ||
    (value.revoked_at === null) !== (value.revoked_by_user_id === null)
  )
    throw new ModerationError('service_unavailable');
  return {
    id: value.id,
    serverId,
    userId,
    actorId: value.created_by_user_id,
    requestId: value.request_id,
    reason: value.reason as string | null,
    createdAt: value.created_at,
    revokedAt: value.revoked_at as string | null,
    revokedBy: value.revoked_by_user_id as string | null,
  };
}

function responseError(
  status: number,
  write: boolean,
  cursor: boolean,
): ModerationError {
  if (status === 401) return new ModerationError('session_expired');
  if (status === 403) return new ModerationError('forbidden');
  if (status === 404) return new ModerationError('unavailable');
  if (status === 409) return new ModerationError('conflict');
  if (status === 422)
    return new ModerationError(cursor ? 'invalid_cursor' : 'invalid_input');
  return new ModerationError(write ? 'uncertain' : 'service_unavailable');
}

type Request = Readonly<{
  path: string;
  signal: AbortSignal;
  body?: Readonly<Record<string, unknown>>;
  cursor?: boolean;
  method?: 'DELETE' | 'PATCH';
  noContent?: boolean;
  report?: boolean;
  reportCreation?: boolean;
}>;
const isWrite = (input: Request) =>
  Boolean(input.body || input.method === 'DELETE');
/** Bound fetch and JSON parsing even when the fetch implementation ignores abort.
 * The logical actor is captured before dispatch; token renewal is allowed, but
 * switching logins retires the result. Abort cannot undo a committed ban.
 */
async function request(
  fetcher: typeof fetch,
  url: string,
  input: Request,
): Promise<unknown> {
  const session = getActiveSession();
  if (!session) throw new ModerationError('session_expired');
  if (input.signal.aborted) throw new ModerationError('cancelled');
  const controller = new AbortController();
  let rejectAbort!: (error: Error) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const abort = () => {
    controller.abort();
    rejectAbort(
      new ModerationError(isWrite(input) ? 'uncertain' : 'cancelled'),
    );
  };
  input.signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 15_000);
  try {
    const value = await Promise.race([
      readResponse(fetcher, url, input, session.accessToken, controller.signal),
      aborted,
    ]);
    const active = getActiveSession();
    if (
      active?.identity.userId !== session.identity.userId ||
      active.identity.sessionId !== session.identity.sessionId
    )
      throw new ModerationError('session_expired');
    return value;
  } catch (error) {
    if (error instanceof ModerationError) throw error;
    throw new ModerationError(
      isWrite(input) ? 'uncertain' : 'service_unavailable',
    );
  } finally {
    clearTimeout(timeout);
    input.signal.removeEventListener('abort', abort);
    controller.abort();
  }
}

async function readResponse(
  fetcher: typeof fetch,
  url: string,
  input: Request,
  token: string,
  signal: AbortSignal,
) {
  const response = await fetcher(url + input.path, {
    method: input.method ?? (input.body ? 'POST' : 'GET'),
    cache: 'no-store',
    signal,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(input.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(input.body ? { body: JSON.stringify(input.body) } : {}),
  });
  if (
    !(input.noContent
      ? response.status === 204
      : input.body
        ? response.status === 200 || response.status === 201
        : response.status === 200)
  ) {
    if (
      input.method === 'DELETE' &&
      ![401, 403, 404, 422].includes(response.status)
    )
      throw new ModerationError('uncertain');
    if (input.report)
      throw await reportResponseError(
        response,
        isWrite(input),
        Boolean(input.cursor),
        Boolean(input.reportCreation),
      );
    throw responseError(response.status, isWrite(input), Boolean(input.cursor));
  }
  if (input.noContent) return undefined;
  return response.json();
}

/** The platform supplies only its public Gateway origin. Names reuse Users' existing
 * bounded lookup; the adapter never accepts trusted actor headers or refresh tokens.
 */
export function createGatewayModerationAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: Readonly<{ apiBaseUrl: string; fetch?: typeof fetch }>): ModerationAdapter {
  const base = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/servers`;
  return {
    ...banCatalogOperations(fetcher, base),
    ...membershipOperations(fetcher, base),
    ...banCommandOperations(fetcher, base),
    ...memberMuteOperations(fetcher, base),
    ...auditOperations(fetcher, base),
    ...reportOperations(fetcher, base),
    names: createGatewayProfileNamesReader(apiBaseUrl, fetcher),
  };
}

function auditOperations(
  fetcher: typeof fetch,
  base: string,
): Pick<ModerationAdapter, 'listAudit'> {
  return {
    async listAudit(serverId, cursor, signal) {
      const tail =
        cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      return parseAuditPage(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/moderation/audit?limit=50${tail}`,
          signal,
          cursor: cursor !== null,
        }),
        serverId,
      );
    },
  };
}

async function reportResponseError(
  response: Response,
  write: boolean,
  cursor: boolean,
  creation: boolean,
): Promise<ModerationError> {
  if (response.status === 409) {
    try {
      const body: unknown = await response.json();
      if (record(body) && exactKeys(body, ['detail'])) {
        if (body.detail === 'report_already_pending')
          return new ModerationError('report_already_pending');
        if (body.detail === 'report_request_conflict')
          return new ModerationError('report_request_conflict');
        if (body.detail === 'report_already_resolved')
          return new ModerationError('report_already_resolved');
      }
    } catch {
      // Unknown bodies stay neutral below.
    }
  }
  if (response.status === 503 && creation)
    return new ModerationError('message_validation_unavailable');
  return responseError(response.status, write, cursor);
}

/** Membership reads and exact-incarnation removal share transport and identity,
 * but roster observations never authorize a command or retarget an old retry.
 */
function membershipOperations(
  fetcher: typeof fetch,
  base: string,
): Pick<ModerationAdapter, 'list' | 'kick'> {
  return {
    async kick(serverId, membershipId, signal) {
      if (!isUuid(membershipId)) throw new ModerationError('invalid_input');
      await request(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}`,
        signal,
        method: 'DELETE',
        noContent: true,
      });
    },
    async list(serverId, cursor, signal) {
      const tail =
        cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      return parsePage(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/moderation/members?limit=50${tail}`,
          signal,
          cursor: cursor !== null,
        }),
        serverId,
      );
    },
  };
}

function banCommandOperations(
  fetcher: typeof fetch,
  base: string,
): Pick<ModerationAdapter, 'ban' | 'current'> {
  return {
    async ban(serverId, command, signal) {
      if (
        !isUuid(command.userId) ||
        !isUuid(command.requestId) ||
        validateBanReason(command.reason ?? '')
      )
        throw new ModerationError('invalid_input');
      const value = await request(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/bans`,
        signal,
        body: {
          user_id: command.userId,
          request_id: command.requestId,
          reason: command.reason,
        },
      });
      return parseAcknowledgement(value, serverId, command);
    },
    async current(serverId, userId, signal) {
      return parseBan(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/bans/${encodeURIComponent(userId)}/current`,
          signal,
        }),
        serverId,
        userId,
      );
    },
  };
}

function memberMuteOperations(
  fetcher: typeof fetch,
  base: string,
): Pick<ModerationAdapter, 'applyMute' | 'currentMute' | 'revokeMute'> {
  return {
    async applyMute(serverId, command, signal) {
      validateMuteCommand(command);
      const value = await request(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/members/${encodeURIComponent(command.membershipId)}/mutes`,
        signal,
        body: {
          request_id: command.requestId,
          expires_at: command.expiresAt,
          reason: command.reason,
        },
      });
      return parseMuteAcknowledgement(value, serverId, command);
    },
    async currentMute(serverId, membershipId, signal) {
      if (!isUuid(membershipId)) throw new ModerationError('invalid_input');
      return parseMute(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}/mutes/current`,
          signal,
        }),
        serverId,
        membershipId,
      );
    },
    async revokeMute(serverId, membershipId, muteId, signal) {
      if (!isUuid(membershipId) || !isUuid(muteId))
        throw new ModerationError('invalid_input');
      await request(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}/mutes/${encodeURIComponent(muteId)}`,
        signal,
        method: 'DELETE',
        noContent: true,
      });
    },
  };
}

function validateMuteCommand(command: MuteCommand): void {
  if (
    !isUuid(command.membershipId) ||
    !isUuid(command.requestId) ||
    !isDate(command.expiresAt) ||
    !(command.reason === null || typeof command.reason === 'string')
  )
    throw new ModerationError('invalid_input');
}

/** Catalog pages are current observations, not membership-version snapshots.
 * Retained ban IDs are the only safe revocation target; Users names are enriched
 * separately and never determine identity or permission.
 */
function parseBanPage(value: unknown, serverId: string): ServerBanPage {
  if (
    !record(value) ||
    value.server_id !== serverId ||
    !Array.isArray(value.bans) ||
    value.bans.length > 50 ||
    !(value.next_cursor === null || isUuid(value.next_cursor))
  )
    throw new ModerationError('service_unavailable');
  const bans = value.bans.map((item: unknown) => {
    if (!record(item) || !isUuid(item.user_id))
      throw new ModerationError('service_unavailable');
    const ban = parseBan(item, serverId, item.user_id);
    if (ban.revokedAt !== null)
      throw new ModerationError('service_unavailable');
    return ban;
  });
  if (
    new Set(bans.map((ban) => ban.id)).size !== bans.length ||
    new Set(bans.map((ban) => ban.userId)).size !== bans.length ||
    (value.next_cursor !== null && bans.length === 0)
  )
    throw new ModerationError('service_unavailable');
  return { serverId, bans, nextCursor: value.next_cursor as string | null };
}

/** DELETE is bodyless and may return an earlier moderator's unchanged audit.
 * Validate the retained ID and completed revocation, not the current actor as
 * revoker. Unclassified or malformed write results remain uncertain.
 */
function banCatalogOperations(fetcher: typeof fetch, base: string) {
  return {
    async listBans(
      serverId: string,
      cursor: string | null,
      signal: AbortSignal,
    ) {
      const tail =
        cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      return parseBanPage(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/bans?limit=50${tail}`,
          signal,
          cursor: cursor !== null,
        }),
        serverId,
      );
    },
    async revokeBan(serverId: string, banId: string, signal: AbortSignal) {
      if (!isUuid(banId)) throw new ModerationError('invalid_input');
      const value = await request(fetcher, base, {
        path: `/${encodeURIComponent(serverId)}/bans/${encodeURIComponent(banId)}`,
        signal,
        method: 'DELETE',
      });
      try {
        if (!record(value) || !isUuid(value.user_id)) throw new Error();
        const ban = parseBan(value, serverId, value.user_id);
        if (ban.id !== banId || ban.revokedAt === null) throw new Error();
        return ban;
      } catch {
        throw new ModerationError('uncertain');
      }
    },
  };
}

function parseReportTarget(value: unknown) {
  if (!record(value) || typeof value.type !== 'string')
    throw new ModerationError('service_unavailable');
  if (
    value.type === 'user' &&
    exactKeys(value, ['type', 'user_id']) &&
    isUuid(value.user_id)
  )
    return { type: 'user' as const, userId: value.user_id };
  if (
    value.type === 'message' &&
    exactKeys(value, [
      'type',
      'channel_id',
      'message_id',
      'author_user_id',
      'message_created_at',
    ]) &&
    isUuid(value.channel_id) &&
    isUuid(value.message_id) &&
    isUuid(value.author_user_id) &&
    isDate(value.message_created_at)
  )
    return {
      type: 'message' as const,
      channelId: value.channel_id,
      messageId: value.message_id,
      authorUserId: value.author_user_id,
      messageCreatedAt: value.message_created_at,
    };
  throw new ModerationError('service_unavailable');
}

function parseReport(value: unknown, serverId: string): ModerationReport {
  if (
    !record(value) ||
    !exactKeys(value, [
      'id',
      'server_id',
      'reporter_user_id',
      'request_id',
      'target',
      'reason',
      'status',
      'created_at',
      'resolved_at',
      'resolved_by_user_id',
    ]) ||
    !isUuid(value.id) ||
    value.server_id !== serverId ||
    !isUuid(value.reporter_user_id) ||
    !isUuid(value.request_id) ||
    typeof value.reason !== 'string' ||
    validateModerationReportReason(value.reason) ||
    normalizeModerationReportReason(value.reason) !== value.reason ||
    !moderationReportStatuses.includes(
      value.status as ModerationReportStatus,
    ) ||
    !isDate(value.created_at) ||
    !nullableDate(value.resolved_at) ||
    !nullableUuid(value.resolved_by_user_id) ||
    (value.status === 'pending') !== (value.resolved_at === null) ||
    (value.status === 'pending') !== (value.resolved_by_user_id === null)
  )
    throw new ModerationError('service_unavailable');
  return {
    id: value.id,
    serverId,
    reporterUserId: value.reporter_user_id,
    requestId: value.request_id,
    target: parseReportTarget(value.target),
    reason: value.reason,
    status: value.status as ModerationReportStatus,
    createdAt: value.created_at,
    resolvedAt: value.resolved_at as string | null,
    resolvedByUserId: value.resolved_by_user_id as string | null,
  };
}

function parseReportPage(
  value: unknown,
  serverId: string,
): ModerationReportPage {
  if (
    !record(value) ||
    !exactKeys(value, ['server_id', 'reports', 'next_cursor']) ||
    value.server_id !== serverId ||
    !Array.isArray(value.reports) ||
    value.reports.length > 50 ||
    !(value.next_cursor === null || isUuid(value.next_cursor))
  )
    throw new ModerationError('service_unavailable');
  const reports = value.reports.map((item) => parseReport(item, serverId));
  if (
    reports.some((report) => report.status !== 'pending') ||
    new Set(reports.map((report) => report.id)).size !== reports.length ||
    (value.next_cursor !== null && reports.length === 0) ||
    reports.some((report, index) => {
      const previous = reports[index - 1];
      if (!previous) return false;
      const time = Date.parse(report.createdAt);
      const previousTime = Date.parse(previous.createdAt);
      return (
        time > previousTime ||
        (time === previousTime && report.id.localeCompare(previous.id) >= 0)
      );
    })
  )
    throw new ModerationError('service_unavailable');
  return {
    serverId,
    reports,
    nextCursor: value.next_cursor as string | null,
  };
}

function reportOperations(fetcher: typeof fetch, base: string) {
  return {
    async createReport(
      serverId: string,
      command: CreateModerationReportCommand,
      signal: AbortSignal,
    ) {
      validateReportCommand(command);
      const target =
        command.target.type === 'user'
          ? { type: 'user', user_id: command.target.userId }
          : {
              type: 'message',
              channel_id: command.target.channelId,
              message_id: command.target.messageId,
            };
      const result = parseReport(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/moderation/reports`,
          signal,
          report: true,
          reportCreation: true,
          body: {
            request_id: command.requestId,
            target,
            reason: command.reason,
          },
        }),
        serverId,
      );
      assertCreatedReport(result, command);
      return result;
    },
    async listReports(
      serverId: string,
      cursor: string | null,
      signal: AbortSignal,
    ) {
      const tail = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      return parseReportPage(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/moderation/reports?limit=50${tail}`,
          signal,
          cursor: cursor !== null,
          report: true,
        }),
        serverId,
      );
    },
    async resolveReport(
      serverId: string,
      reportId: string,
      status: Exclude<ModerationReportStatus, 'pending'>,
      signal: AbortSignal,
    ) {
      if (!isUuid(reportId) || !['reviewed', 'dismissed'].includes(status))
        throw new ModerationError('invalid_input');
      const result = parseReport(
        await request(fetcher, base, {
          path: `/${encodeURIComponent(serverId)}/moderation/reports/${encodeURIComponent(reportId)}`,
          signal,
          method: 'PATCH',
          report: true,
          body: { status },
        }),
        serverId,
      );
      if (result.id !== reportId || result.status !== status)
        throw new ModerationError('uncertain');
      return result;
    },
  };
}

function validateReportCommand(command: CreateModerationReportCommand) {
  if (
    !isUuid(command.requestId) ||
    validateModerationReportReason(command.reason) ||
    normalizeModerationReportReason(command.reason) !== command.reason ||
    (command.target.type === 'user'
      ? !isUuid(command.target.userId)
      : !isUuid(command.target.channelId) || !isUuid(command.target.messageId))
  )
    throw new ModerationError('invalid_input');
}

function assertCreatedReport(
  result: ModerationReport,
  command: CreateModerationReportCommand,
) {
  const targetMatches =
    result.target.type === command.target.type &&
    (command.target.type === 'user' && result.target.type === 'user'
      ? result.target.userId === command.target.userId
      : command.target.type === 'message' && result.target.type === 'message'
        ? result.target.channelId === command.target.channelId &&
          result.target.messageId === command.target.messageId
        : false);
  if (
    result.requestId !== command.requestId ||
    result.reporterUserId !== getActiveSession()?.identity.userId ||
    result.reason !== command.reason ||
    result.status !== 'pending' ||
    !targetMatches
  )
    throw new ModerationError('uncertain');
}

/** A successful HTTP status alone cannot prove this actor's exact command.
 * A malformed acknowledgement freezes the same intent for reconciliation.
 */
function parseAcknowledgement(
  value: unknown,
  serverId: string,
  command: BanCommand,
) {
  try {
    const ban = parseBan(value, serverId, command.userId);
    if (
      ban.requestId !== command.requestId ||
      ban.actorId !== getActiveSession()?.identity.userId ||
      ban.reason !== command.reason
    )
      throw new ModerationError('uncertain');
    return ban;
  } catch {
    throw new ModerationError('uncertain');
  }
}

/** A mute acknowledgement resolves an intent only when it is the exact command
 * issued by the current moderator. Malformed successes remain uncertain so an
 * explicit retry can preserve the request identity.
 */
function parseMuteAcknowledgement(
  value: unknown,
  serverId: string,
  command: MuteCommand,
) {
  try {
    const mute = parseMute(value, serverId, command.membershipId);
    if (
      mute.requestId !== command.requestId ||
      mute.actorId !== getActiveSession()?.identity.userId ||
      Date.parse(mute.expiresAt) !== Date.parse(command.expiresAt) ||
      mute.reason !== command.reason ||
      mute.revokedAt !== null
    )
      throw new Error();
    return mute;
  } catch {
    throw new ModerationError('uncertain');
  }
}
