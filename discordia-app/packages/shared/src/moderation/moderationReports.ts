export const moderationReportStatuses = [
  'pending',
  'reviewed',
  'dismissed',
] as const;

export type ModerationReportStatus = (typeof moderationReportStatuses)[number];

export type UserReportTarget = Readonly<{
  type: 'user';
  userId: string;
}>;

export type MessageReportTarget = Readonly<{
  type: 'message';
  channelId: string;
  messageId: string;
  authorUserId: string;
  messageCreatedAt: string;
}>;

export type ModerationReportTarget = UserReportTarget | MessageReportTarget;

export type CreateModerationReportTarget =
  | UserReportTarget
  | Readonly<{
      type: 'message';
      channelId: string;
      messageId: string;
    }>;

export type CreateModerationReportCommand = Readonly<{
  requestId: string;
  target: CreateModerationReportTarget;
  reason: string;
}>;

export type ModerationReport = Readonly<{
  id: string;
  serverId: string;
  reporterUserId: string;
  requestId: string;
  target: ModerationReportTarget;
  reason: string;
  status: ModerationReportStatus;
  createdAt: string;
  resolvedAt: string | null;
  resolvedByUserId: string | null;
}>;

export type NamedModerationReport = ModerationReport &
  Readonly<{
    reporterName?: string;
    targetName?: string;
    resolverName?: string;
  }>;

export type ModerationReportPage = Readonly<{
  serverId: string;
  reports: readonly ModerationReport[];
  nextCursor: string | null;
}>;

export type ModerationReportAdapter = Readonly<{
  createReport(
    serverId: string,
    command: CreateModerationReportCommand,
    signal: AbortSignal,
  ): Promise<ModerationReport>;
  listReports(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<ModerationReportPage>;
  resolveReport(
    serverId: string,
    reportId: string,
    status: Exclude<ModerationReportStatus, 'pending'>,
    signal: AbortSignal,
  ): Promise<ModerationReport>;
}>;

/** Match Servers' 500-code-point raw limit and Python whitespace trimming. */
export function validateModerationReportReason(
  reason: string,
): string | undefined {
  if ([...reason].length > 500)
    return 'El motivo puede tener hasta 500 caracteres.';
  if (reason.includes('\0'))
    return 'El motivo no puede contener caracteres nulos.';
  if (!normalizeModerationReportReason(reason))
    return 'Escribí un motivo para el reporte.';
  return undefined;
}

export function normalizeModerationReportReason(reason: string): string {
  return reason.replace(
    // eslint-disable-next-line no-control-regex -- Servers strips separator controls.
    /^[\p{White_Space}\u001C-\u001F]+|[\p{White_Space}\u001C-\u001F]+$/gu,
    '',
  );
}

export function moderationReportTargetUserId(
  target: ModerationReportTarget,
): string {
  return target.type === 'user' ? target.userId : target.authorUserId;
}

export function formatModerationReportTime(value: string): string {
  return new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
