import type {
  NotificationMode,
  NotificationPreferences,
} from './notificationPreferences';
import type { NotificationMentionState } from './notificationMentions';
export type NotificationAlertState = Readonly<{
  preferences?: NotificationPreferences;
  membershipId: string;
  serverMuted: boolean;
  mutedChannelIds: readonly string[];
  channelSequences: Readonly<Record<string, string>>;
}>;
export type ServerUnreadSnapshot = Readonly<{
  serverId: string;
  hasUnread: boolean;
  alertState?: NotificationAlertState;
  mentionState?: NotificationMentionState;
  unreadChannelIds: readonly string[];
}>;

export type UnreadAdapter = Readonly<{
  readServer(
    serverId: string,
    signal: AbortSignal,
  ): Promise<ServerUnreadSnapshot>;
  markChannel?(
    serverId: string,
    channelId: string,
    sequence: number,
    signal: AbortSignal,
  ): Promise<number>;
  setPreference?(
    serverId: string,
    channelId: string | undefined,
    mode: NotificationMode | null,
    signal: AbortSignal,
  ): Promise<void>;
  setMute?(
    serverId: string,
    channelId: string | undefined,
    muted: boolean,
    signal: AbortSignal,
  ): Promise<void>;
  markAll?(signal: AbortSignal): Promise<void>;
}>;

export type UnreadErrorCode =
  | 'session_expired'
  | 'unavailable'
  | 'service_unavailable'
  | 'read_conflict'
  | 'network_error'
  | 'unexpected_response';

export class UnreadError extends Error {
  constructor(readonly code: UnreadErrorCode) {
    super(code);
  }
}

export function unreadError(error: unknown): UnreadError {
  return error instanceof UnreadError
    ? error
    : new UnreadError('network_error');
}

export function unreadErrorMessage(error: unknown): string {
  switch (unreadError(error).code) {
    case 'session_expired':
      return 'La sesión terminó. Volvé a iniciar sesión.';
    case 'unavailable':
      return 'No pudimos consultar la actividad sin leer.';
    case 'service_unavailable':
      return 'La actividad sin leer no está disponible por el momento.';
    case 'read_conflict':
      return 'El mensaje todavía no se puede confirmar. Intentá nuevamente.';
    case 'network_error':
      return 'No pudimos consultar la actividad sin leer.';
    case 'unexpected_response':
      return 'No pudimos interpretar la actividad sin leer.';
  }
}
