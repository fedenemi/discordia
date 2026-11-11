/** Servers owns these immutable audit facts and their newest-first order. */
export const moderationAuditActions = [
  'member_muted',
  'member_mute_revoked',
  'user_banned',
  'user_ban_revoked',
  'message_deleted_by_moderator',
] as const;

export type ModerationAuditAction = (typeof moderationAuditActions)[number];

export type ModerationAuditEntry = Readonly<{
  id: string;
  action: ModerationAuditAction;
  actorUserId: string;
  targetUserId: string;
  occurredAt: string;
  channelId: string | null;
  messageId: string | null;
}>;

export type NamedModerationAuditEntry = ModerationAuditEntry &
  Readonly<{
    actorName?: string;
    targetName?: string;
  }>;

export type ModerationAuditPage = Readonly<{
  serverId: string;
  entries: readonly ModerationAuditEntry[];
  nextCursor: string | null;
}>;

const labels: Record<ModerationAuditAction, string> = {
  member_muted: 'Mute aplicado',
  member_mute_revoked: 'Mute revocado',
  user_banned: 'Usuario baneado',
  user_ban_revoked: 'Baneo revocado',
  message_deleted_by_moderator: 'Mensaje eliminado por moderación',
};

export function moderationAuditActionLabel(
  action: ModerationAuditAction,
): string {
  return labels[action];
}

/** Format the authoritative instant for presentation without changing its value. */
export function formatModerationAuditTime(value: string): string {
  return new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
