import {
  channelReactionOptions,
  channelSendNotice,
  customEmojiLookup,
  reactionLabel,
  useActionToastMessage,
  useChannelAuthorSummaries,
  useChannelMessages,
  useChannelReadProgress,
  useCustomEmojis,
  useMentionOptions,
  useMessageMentionNames,
  type ChannelMessage,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';
import { AnimatePresence } from 'motion/react';
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useServices } from '../../app/SignedIn';
import { Menu, type MenuAnchor, type MenuItem } from '../../design/overlays';
import { Button, Skeleton } from '../../design/primitives';
import { Composer } from './Composer';
import { DeleteMessageDialog, ReportMessageDialog } from './MessageDialogs';
import { MessageRow, type Chat, type RowContext } from './MessageRow';
import { buildTimeline } from './timeline';
import './messages.css';

/** Distance from the end, in pixels, that still counts as "at the newest". */
const BOTTOM_SLACK = 48;

function subscribeToAttention(notify: () => void) {
  document.addEventListener('visibilitychange', notify);
  window.addEventListener('focus', notify);
  window.addEventListener('blur', notify);
  return () => {
    document.removeEventListener('visibilitychange', notify);
    window.removeEventListener('focus', notify);
    window.removeEventListener('blur', notify);
  };
}

/** True while this tab is visible and focused: only then is a message "read". */
function useAttention(): boolean {
  return useSyncExternalStore(
    subscribeToAttention,
    () => document.visibilityState === 'visible' && document.hasFocus(),
  );
}

/**
 * Scroll behaviour of the message list: stay pinned to the newest message
 * while the user is there, keep the same message under the eye when older
 * history is inserted above, and ask for older history near the top.
 */
function useTimelineScroll(chat: Chat) {
  const list = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const anchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const count = chat.messages.length;

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    if (anchor.current) {
      // Older messages arrived: restore the previous visual position.
      element.scrollTop =
        anchor.current.top + (element.scrollHeight - anchor.current.height);
      anchor.current = undefined;
    } else if (atBottom) {
      element.scrollTop = element.scrollHeight;
    }
    // `count` is the trigger; `atBottom` is read as it was before the change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  function onScroll() {
    const element = list.current;
    if (!element) return;
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    setAtBottom(distance <= BOTTOM_SLACK);
    if (element.scrollTop < 80 && chat.hasPrevious && !chat.loadingHistory) {
      anchor.current = { height: element.scrollHeight, top: element.scrollTop };
      void chat.loadPrevious();
    }
  }

  function toBottom() {
    const element = list.current;
    if (element) element.scrollTop = element.scrollHeight;
    setAtBottom(true);
  }
  return { list, atBottom, onScroll, toBottom };
}

type Scope = { server: ServerDetail; channel: ServerChannel };

/** Names, avatars and emojis needed to draw the loaded messages. */
function usePresentation({ server, channel }: Scope, chat: Chat) {
  const services = useServices();
  const emojis = useCustomEmojis(server.id, services.servers.customEmojis);
  const list = emojis.catalog?.emojis;
  const catalog = useMemo(() => customEmojiLookup(list), [list]);
  const authors = useChannelAuthorSummaries(
    server.id,
    channel.id,
    chat.messages,
    services.profileNames.readSummaries,
  );
  const roles = useMentionOptions(
    server.id,
    channel.id,
    'role',
    services.mentionOptions,
  );
  const mentionNames = useMessageMentionNames(
    server.id,
    channel.id,
    chat.messages,
    services.profileNames,
    roles.options,
  );
  return { emojis: list ?? [], catalog, authors, mentionNames };
}

type OpenMenu = { message: ChannelMessage; anchor: MenuAnchor };

function messageItems(
  chat: Chat,
  message: ChannelMessage,
  emojis: ReturnType<typeof usePresentation>['emojis'],
  onReport: (message: ChannelMessage) => void,
): MenuItem[] {
  const reactions = channelReactionOptions(message.reactions, emojis)
    .slice(0, 8)
    .map((emoji) => ({
      label: `Reaccionar ${reactionLabel(emoji)}`,
      disabled: !chat.canReact,
      onSelect: () => void chat.reactToMessage(message.id, emoji),
    }));
  const items: MenuItem[] = [...reactions];
  if (message.content) {
    items.push({
      label: 'Copiar texto',
      onSelect: () =>
        void navigator.clipboard?.writeText(message.content ?? ''),
    });
  }
  if (chat.canEdit && message.own && message.content !== null) {
    items.push({ label: 'Editar', onSelect: () => chat.startEdit(message) });
  }
  if (!message.own) {
    items.push({
      label: 'Reportar mensaje',
      onSelect: () => onReport(message),
    });
  }
  if (chat.canDelete && (message.own || chat.canManageMessages)) {
    items.push({
      label: 'Eliminar',
      danger: true,
      onSelect: () => chat.startDelete(message),
    });
  }
  return items;
}

function StatusStrip({ chat }: { chat: Chat }) {
  if (chat.status === 'connected') return null;
  const failed = chat.status === 'error' || chat.status === 'closed';
  return (
    <div className="conversation__status" role="status">
      {failed ? 'Sin conexión con el canal.' : 'Conectando…'}
      {failed ? (
        <Button variant="ghost" onClick={chat.retry}>
          Reconectar
        </Button>
      ) : null}
    </div>
  );
}

function HistoryEdge({ chat }: { chat: Chat }) {
  if (chat.historyError) {
    return (
      <div className="conversation__edge" role="alert">
        {chat.historyError}
        <Button variant="ghost" onClick={chat.retryHistory}>
          Reintentar
        </Button>
      </div>
    );
  }
  if (chat.loadingHistory || !chat.historyReady) {
    return (
      <div className="conversation__edge" role="status" aria-label="Cargando">
        <Skeleton width="40%" />
        <Skeleton width="70%" />
      </div>
    );
  }
  return chat.hasPrevious ? null : (
    <p className="conversation__edge">Este es el comienzo del canal.</p>
  );
}

export type ConversationProps = Scope & {
  /** Reloads the server's navigation after the channel reports a change. */
  onRefreshNavigation: () => void;
};

/** Live channel state plus everything derived from it for rendering. */
function useConversation(props: ConversationProps) {
  const { server, channel } = props;
  const services = useServices();
  const chat = useChannelMessages(
    server.id,
    channel.id,
    services.messages,
    undefined,
    {
      canManageMessages: server.canManageMessages === true,
      refreshNavigation: props.onRefreshNavigation,
    },
  );
  const view = usePresentation(props, chat);
  const scroll = useTimelineScroll(chat);
  const attention = useAttention();
  useChannelReadProgress(
    server.id,
    channel.id,
    chat.contiguousSequence,
    scroll.atBottom && attention,
  );
  useActionToastMessage(
    chat.editFeedback || chat.messageFeedback || chat.reactionOperation?.error,
  );
  const rows = useMemo(() => buildTimeline(chat.messages), [chat.messages]);
  return { chat, view, scroll, rows };
}

/**
 * A text channel: its live history, the composer, and the per-message menus
 * and dialogs. It is keyed by channel id by its parent, so drafts, scroll
 * position and pending actions never leak between channels.
 */
export function Conversation(props: ConversationProps) {
  const { chat, view, scroll, rows } = useConversation(props);
  const [menu, setMenu] = useState<OpenMenu>();
  const [reporting, setReporting] = useState<ChannelMessage>();
  const context: RowContext = {
    chat,
    authors: view.authors,
    mentionNames: view.mentionNames,
    catalog: view.catalog,
    onMenu: (message, anchor) => setMenu({ message, anchor }),
  };

  if (chat.forbidden) {
    return (
      <div className="empty-state" role="alert">
        <h2>No tenés acceso a este canal.</h2>
      </div>
    );
  }
  return (
    <div className="conversation">
      <StatusStrip chat={chat} />
      <Timeline rows={rows} context={context} scroll={scroll} />
      <Composer
        chat={chat}
        serverId={props.server.id}
        channelId={props.channel.id}
        channelName={props.channel.name}
        emojis={view.emojis}
        sendNotice={channelSendNotice(props.server, props.channel)}
      />
      <ConversationOverlays
        chat={chat}
        serverId={props.server.id}
        emojis={view.emojis}
        menu={menu}
        reporting={reporting}
        onCloseMenu={() => setMenu(undefined)}
        onReport={setReporting}
      />
    </div>
  );
}

type TimelineProps = {
  rows: ReturnType<typeof buildTimeline>;
  context: RowContext;
  scroll: ReturnType<typeof useTimelineScroll>;
};

function Timeline({ rows, context, scroll }: TimelineProps) {
  return (
    <div className="conversation__viewport">
      <div
        ref={scroll.list}
        className="conversation__scroll"
        onScroll={scroll.onScroll}
      >
        <HistoryEdge chat={context.chat} />
        <ol className="conversation__list" aria-label="Mensajes">
          {rows.map((row) =>
            row.kind === 'day' ? (
              <li key={row.key} className="conversation__day">
                <span>{row.label}</span>
              </li>
            ) : (
              <MessageRow
                key={row.key}
                message={row.message}
                compact={row.compact}
                context={context}
              />
            ),
          )}
        </ol>
      </div>
      {scroll.atBottom ? null : (
        <button
          type="button"
          className="conversation__jump"
          onClick={scroll.toBottom}
        >
          Ir a lo más nuevo
        </button>
      )}
    </div>
  );
}

type OverlaysProps = {
  chat: Chat;
  serverId: string;
  emojis: ReturnType<typeof usePresentation>['emojis'];
  menu: OpenMenu | undefined;
  reporting: ChannelMessage | undefined;
  onCloseMenu: () => void;
  onReport: (message: ChannelMessage | undefined) => void;
};

function ConversationOverlays(props: OverlaysProps) {
  const { chat, menu } = props;
  return (
    <AnimatePresence>
      {menu ? (
        <Menu
          key="menu"
          label="Acciones del mensaje"
          anchor={menu.anchor}
          items={messageItems(chat, menu.message, props.emojis, props.onReport)}
          onClose={props.onCloseMenu}
        />
      ) : null}
      {chat.deleting ? <DeleteMessageDialog key="delete" chat={chat} /> : null}
      {props.reporting ? (
        <ReportMessageDialog
          key="report"
          serverId={props.serverId}
          message={props.reporting}
          onClose={() => props.onReport(undefined)}
        />
      ) : null}
    </AnimatePresence>
  );
}
