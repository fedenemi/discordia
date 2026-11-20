import type {
  DirectConnection,
  DirectMessage,
  NotificationHistoryItem,
} from '@discordia/shared';

/** Text for the strip above a direct conversation, or nothing when live. */
export function connectionNotice(connection: DirectConnection): string | undefined {
  switch (connection) {
    case 'connecting':
      return 'Conectando…';
    case 'recovering':
      return 'Recuperando mensajes…';
    case 'disconnected':
      return 'Sin conexión. Los mensajes nuevos van a llegar al reconectar.';
    case 'connected':
      return undefined;
  }
}

export type SendState = Readonly<{
  draft: string;
  fileCount: number;
  pending: boolean;
  uncertain: boolean;
  connection: DirectConnection;
}>;

/**
 * Whether the send button may act. An uncertain delivery blocks a new send:
 * the session must first learn (through its retry) whether the previous message
 * was stored, or the same text could be delivered twice.
 */
export function canSend(state: SendState): boolean {
  if (state.pending || state.uncertain) return false;
  if (state.connection !== 'connected') return false;
  return state.draft.trim().length > 0 || state.fileCount > 0;
}

export type MessageAction = 'copy' | 'edit' | 'delete';

/** Actions offered on a long-pressed direct message. */
export function messageActions(message: DirectMessage): MessageAction[] {
  if (message.deleted || message.pending) return [];
  const actions: MessageAction[] = message.content ? ['copy'] : [];
  return message.own ? [...actions, 'edit', 'delete'] : actions;
}

const stamp = new Intl.DateTimeFormat('es-AR', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export type HistoryNames = Readonly<{
  users: ReadonlyMap<string, string>;
  servers: ReadonlyMap<string, string>;
}>;

/** Title, detail and icon name for one row of the notification centre. */
export function describeHistoryItem(item: NotificationHistoryItem, names: HistoryNames) {
  const when = stamp.format(new Date(item.createdAt));
  if (item.kind === 'direct') {
    const author = names.users.get(item.authorId) ?? 'Alguien';
    return { icon: 'message' as const, title: `${author} te escribió`, detail: when };
  }
  const server = names.servers.get(item.serverId);
  return {
    icon: 'at' as const,
    title: server ? `Te mencionaron en ${server}` : 'Te mencionaron',
    detail: when,
  };
}
