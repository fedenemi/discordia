import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';
import { presetRange } from '../metrics/metrics';

/*
 * A dossier is composed in the browser from three owner reads through Gateway:
 * Users (account, activity days, platform actions), Servers (memberships, reports,
 * moderation audit) and Communications (server message activity). Each owner
 * authorizes staff itself; these adapters only validate the consumed JSON so a
 * malformed or unexpected body never renders, and they keep no other fields.
 */

export type Report = {
  id: string;
  serverId: string;
  reporterUserId: string;
  target:
    | { type: 'user'; userId: string }
    | { type: 'message'; channelId: string; messageId: string; authorUserId: string };
  reason: string;
  status: 'pending' | 'reviewed' | 'dismissed';
  createdAt: string;
  resolvedAt: string | null;
  resolvedByUserId: string | null;
};
export type ModerationAction = {
  id: string;
  serverId: string | null;
  action: string;
  actorUserId: string;
  targetUserId: string;
  occurredAt: string;
  channelId: string | null;
  messageId: string | null;
};
export type AccountAction = {
  id: string;
  action: string;
  origin: 'staff' | 'bootstrap';
  actorUserId: string | null;
  actorName: string | null;
  createdAt: string;
};
export type UserAccountDossier = {
  account: {
    id: string;
    email: string;
    name: string;
    status: 'active' | 'suspended';
    createdAt: string;
  };
  activity: {
    startDate: string;
    endDate: string;
    activeDays: string[];
    trackingStartedAt: string | null;
  };
  accountActions: AccountAction[];
  moreAccountActions: boolean;
};
export type Membership = {
  serverId: string;
  serverName: string;
  joinedAt: string;
  isOwner: boolean;
  suspendedAt: string | null;
};
export type UserCommunityDossier = {
  memberships: Membership[];
  moreMemberships: boolean;
  reports: Report[];
  moreReports: boolean;
  moderationActions: ModerationAction[];
  moreModerationActions: boolean;
};
export type ServerDossier = {
  server: {
    id: string;
    name: string;
    createdAt: string;
    suspendedAt: string | null;
    memberCount: number;
    ownerUserId: string | null;
  };
  reports: Report[];
  moreReports: boolean;
  moderationActions: ModerationAction[];
  moreModerationActions: boolean;
};
export type DailyCount = { date: string; count: number | null };
export type ServerActivity = {
  startDate: string;
  endDate: string;
  messagesSent: number | null;
  activeMembers: number | null;
  complete: boolean;
  coverageStartedAt: string;
  days: { date: string; messages: number | null; activeMembers: number | null }[];
};

export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const auditActions = new Set([
  'member_muted',
  'member_mute_revoked',
  'user_banned',
  'user_ban_revoked',
  'message_deleted_by_moderator',
]);
const accountActions = new Set([
  'suspended',
  'reactivated',
  'staff_granted',
  'staff_revoked',
]);

function invalid(): never {
  throw new ApiError(200, 'invalid_response');
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) invalid();
  return value;
}
function optionalId(value: unknown): string | null {
  return value === null ? null : id(value);
}
function time(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !timestampPattern.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    invalid();
  return value;
}
function optionalTime(value: unknown): string | null {
  return value === null ? null : time(value);
}
function day(value: unknown): string {
  if (typeof value !== 'string' || !datePattern.test(value)) invalid();
  return value;
}
function text(value: unknown): string {
  if (typeof value !== 'string') invalid();
  return value;
}
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid();
  return value;
}
function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalid();
  return value as number;
}
function list<T>(value: unknown, limit: number, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value.map(parse);
}

function parseReport(value: unknown): Report {
  const body = record(value);
  const target = record(body.target);
  const status = body.status;
  if (status !== 'pending' && status !== 'reviewed' && status !== 'dismissed') invalid();
  const resolvedAt = optionalTime(body.resolved_at);
  const resolvedByUserId = optionalId(body.resolved_by_user_id);
  if (
    (status === 'pending') !== (resolvedAt === null) ||
    !resolvedAt !== !resolvedByUserId
  )
    invalid();
  return {
    id: id(body.id),
    serverId: id(body.server_id),
    reporterUserId: id(body.reporter_user_id),
    target:
      target.type === 'user'
        ? { type: 'user', userId: id(target.user_id) }
        : target.type === 'message'
          ? {
              type: 'message',
              channelId: id(target.channel_id),
              messageId: id(target.message_id),
              authorUserId: id(target.author_user_id),
            }
          : invalid(),
    reason: text(body.reason),
    status,
    createdAt: time(body.created_at),
    resolvedAt,
    resolvedByUserId,
  };
}

function parseModerationAction(value: unknown): ModerationAction {
  const body = record(value);
  if (typeof body.action !== 'string' || !auditActions.has(body.action)) invalid();
  return {
    id: id(body.id),
    serverId: body.server_id === undefined ? null : id(body.server_id),
    action: body.action,
    actorUserId: id(body.actor_user_id),
    targetUserId: id(body.target_user_id),
    occurredAt: time(body.occurred_at),
    channelId: optionalId(body.channel_id),
    messageId: optionalId(body.message_id),
  };
}

function parseAccountAction(value: unknown): AccountAction {
  const body = record(value);
  if (typeof body.action !== 'string' || !accountActions.has(body.action)) invalid();
  if (body.origin !== 'staff' && body.origin !== 'bootstrap') invalid();
  return {
    id: id(body.id),
    action: body.action,
    origin: body.origin,
    actorUserId: optionalId(body.actor_user_id),
    actorName: body.actor_name === null ? null : text(body.actor_name),
    createdAt: time(body.created_at),
  };
}

/** Read the Users-owned account part; a 404 means the account does not exist. */
export async function readUserAccount(
  userId: string,
  signal?: AbortSignal,
): Promise<UserAccountDossier> {
  const body = record(await apiRequest(`/v1/users/admin/${id(userId)}`, { signal }));
  const account = record(body.account);
  const activity = record(body.activity);
  if (account.status !== 'active' && account.status !== 'suspended') invalid();
  if (id(account.id) !== userId) invalid();
  return {
    account: {
      id: userId,
      email: text(account.email),
      name: text(account.name),
      status: account.status,
      createdAt: time(account.created_at),
    },
    activity: {
      startDate: day(activity.start_date),
      endDate: day(activity.end_date),
      activeDays: list(activity.active_days, 30, day),
      trackingStartedAt: optionalTime(activity.tracking_started_at),
    },
    accountActions: list(body.account_actions, 20, parseAccountAction),
    moreAccountActions: flag(body.more_account_actions),
  };
}

function parseMembership(value: unknown): Membership {
  const body = record(value);
  return {
    serverId: id(body.server_id),
    serverName: text(body.server_name),
    joinedAt: time(body.joined_at),
    isOwner: flag(body.is_owner),
    suspendedAt: optionalTime(body.suspended_at),
  };
}

/** Read Servers' cross-community evidence; an unknown user simply has none. */
export async function readUserCommunity(
  userId: string,
  signal?: AbortSignal,
): Promise<UserCommunityDossier> {
  const path = `/v1/servers/admin/users/${id(userId)}/investigation`;
  const body = record(await apiRequest(path, { signal }));
  if (id(body.user_id) !== userId) invalid();
  return {
    memberships: list(body.memberships, 50, parseMembership),
    moreMemberships: flag(body.more_memberships),
    reports: list(body.reports, 20, parseReport),
    moreReports: flag(body.more_reports),
    moderationActions: list(body.moderation_actions, 20, parseModerationAction),
    moreModerationActions: flag(body.more_moderation_actions),
  };
}

/** Read Servers' dossier for one existing (possibly suspended) server. */
export async function readServerDossier(
  serverId: string,
  signal?: AbortSignal,
): Promise<ServerDossier> {
  const path = `/v1/servers/admin/${id(serverId)}/investigation`;
  const body = record(await apiRequest(path, { signal }));
  const server = record(body.server);
  if (id(server.id) !== serverId) invalid();
  return {
    server: {
      id: serverId,
      name: text(server.name),
      createdAt: time(server.created_at),
      suspendedAt: optionalTime(server.suspended_at),
      memberCount: count(server.member_count),
      ownerUserId: optionalId(server.owner_user_id),
    },
    reports: list(body.reports, 20, parseReport),
    moreReports: flag(body.more_reports),
    moderationActions: list(body.moderation_actions, 20, parseModerationAction),
    moreModerationActions: flag(body.more_moderation_actions),
  };
}

function parseIndicator(value: unknown, days: number) {
  const body = record(value);
  const daily = list(body.daily, days, item => {
    const entry = record(item);
    return {
      date: day(entry.date),
      count: entry.count === null ? null : count(entry.count),
    } satisfies DailyCount;
  });
  if (daily.length !== days) invalid();
  return {
    count: body.count === null ? null : count(body.count),
    complete: flag(body.complete),
    coverageStartedAt: time(body.coverage_started_at),
    daily,
  };
}

/**
 * Read Communications' content-free counters for the last 30 UTC days. Unknown
 * history stays null; Communications cannot say whether the server exists.
 */
export async function readServerActivity(
  serverId: string,
  signal?: AbortSignal,
): Promise<ServerActivity> {
  const range = presetRange(30);
  const query = new URLSearchParams({ start_date: range.start, end_date: range.end });
  const path = `/v1/messages/admin/servers/${id(serverId)}/metrics?${query}`;
  const body = record(await apiRequest(path, { signal }));
  if (id(body.server_id) !== serverId) invalid();
  if (body.start_date !== range.start || body.end_date !== range.end) invalid();
  const messages = parseIndicator(body.messages_sent, 30);
  const members = parseIndicator(body.active_members, 30);
  return {
    startDate: range.start,
    endDate: range.end,
    messagesSent: messages.count,
    activeMembers: members.count,
    complete: messages.complete && members.complete,
    coverageStartedAt: messages.coverageStartedAt,
    days: messages.daily.map((entry, index) => ({
      date: entry.date,
      messages: entry.count,
      activeMembers: members.daily[index]?.count ?? null,
    })),
  };
}

/** Map failures to fixed messages; upstream bodies never reach the page. */
export function investigationMessage(error: unknown, subject: string): string {
  if (!(error instanceof ApiError)) return `${subject} could not be loaded. Try again.`;
  if (error.status === 401)
    return 'Your session could not authorize this request. Sign in again.';
  if (error.status === 403) return 'Staff access is required.';
  if (error.status === 404) return `${subject} was not found.`;
  if (error.status === 422) return 'This identifier is not valid.';
  if (error.code === 'invalid_response')
    return `${subject} returned an unexpected response. Try again.`;
  return `${subject} could not be loaded. Try again.`;
}

const actionLabels: Record<string, string> = {
  member_muted: 'Member muted',
  member_mute_revoked: 'Mute revoked',
  user_banned: 'User banned',
  user_ban_revoked: 'Ban revoked',
  message_deleted_by_moderator: 'Message deleted by moderator',
  suspended: 'Account suspended',
  reactivated: 'Account reactivated',
  staff_granted: 'Staff granted',
  staff_revoked: 'Staff revoked',
};

export function actionLabel(action: string): string {
  return actionLabels[action] ?? action;
}
