import { useEffect, useRef, useState } from 'react';
import {
  useOptionalNotificationSession,
  type ChannelMessagesWithHistoryAdapter,
  type UnreadAdapter,
} from '@discordia/shared';

type ReadStatus = {
  pending?: string;
  feedback?: { serverId: string; message: string; error: boolean };
};

/** An explicit server action acknowledges only sequences read from that server's
 * unread channels. Never use the account-wide markAll command or invent a future
 * sequence. Partial writes are retained and reconciled through Notifications;
 * inaccessible/deleted-only history or newly arrived messages may need a retry. */
async function markUnreadChannels(
  serverId: string,
  unread: UnreadAdapter,
  messages: ChannelMessagesWithHistoryAdapter,
  signal: AbortSignal,
) {
  const snapshot = await unread.readServer(serverId, signal);
  for (const channelId of snapshot.unreadChannelIds) {
    signal.throwIfAborted();
    const page = await messages.loadHistory({
      serverId,
      channelId,
      limit: 1,
      signal,
    });
    const sequence = page.messages.at(-1)?.sequence;
    signal.throwIfAborted();
    if (!sequence) throw new Error('No readable message sequence');
    await unread.markChannel!(serverId, channelId, sequence, signal);
  }
  signal.throwIfAborted();
  const remaining = await unread.readServer(serverId, signal);
  if (remaining.hasUnread) throw new Error('Server still has unread messages');
}

/** Keep the operation above the transient menu. The workspace's session key
 * retires it on logout/replacement; closing a menu never loses an in-flight
 * result. A failed batch is not resent automatically because it may partly apply. */
export function useMarkServerRead(
  unread: UnreadAdapter | undefined,
  messages: ChannelMessagesWithHistoryAdapter,
  refresh: () => void,
) {
  const session = useOptionalNotificationSession();
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<ReadStatus>({});
  useEffect(() => {
    setState({});
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [unread, messages]);
  async function mark(serverId: string) {
    if (!unread?.markChannel || request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    setState({ pending: serverId });
    try {
      await markUnreadChannels(serverId, unread, messages, controller.signal);
      if (controller.signal.aborted) return false;
      setState({});
      return true;
    } catch {
      if (!controller.signal.aborted)
        setState({
          feedback: {
            serverId,
            message:
              'No pudimos marcar todo este servidor. Podés reintentar; los otros servidores no se modificaron.',
            error: true,
          },
        });
      return false;
    } finally {
      if (!controller.signal.aborted) {
        if (session) session.invalidate(serverId);
        else refresh();
      }
      if (request.current === controller) request.current = null;
    }
  }
  return { ...state, mark, available: Boolean(unread?.markChannel) };
}
