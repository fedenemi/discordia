import {
  customEmojiSegments,
  messageMentionSegments,
  reactionKey,
  reactionLabel,
  type ChannelMessage,
  type ChannelReaction,
  type CustomEmoji,
  type MessageAttachment,
  type ReactionEmoji,
} from '@discordia/shared';
import { motion } from 'motion/react';
import { useEffect, useState } from 'react';

import { useServices } from '../../app/SignedIn';
import { Icon } from '../../design/icons';
import { spring } from '../../design/motion';
import { fileSize } from './timeline';

export type Catalog = ReadonlyMap<string, CustomEmoji>;

/** Plain text with the server's custom emoji tokens drawn as images. */
function EmojiText({ text, catalog }: { text: string; catalog: Catalog }) {
  return (
    <>
      {customEmojiSegments(text, catalog).map((segment, index) =>
        segment.kind === 'emoji' ? (
          <img
            key={index}
            className="message__emoji"
            src={segment.emoji.imageUrl}
            alt={segment.text}
            title={segment.text}
          />
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

type ContentProps = {
  message: ChannelMessage;
  /** Display names keyed by mention key; unknown targets fall back to ids. */
  mentionNames: ReadonlyMap<string, string>;
  catalog: Catalog;
};

/**
 * Message text. Only mentions the server approved for this message are
 * highlighted, so typing a token by hand cannot fake a mention.
 */
export function MessageContent({
  message,
  mentionNames,
  catalog,
}: ContentProps) {
  return (
    <p className="message__text">
      {messageMentionSegments(message, mentionNames).map((segment, index) =>
        segment.kind === 'mention' ? (
          <span key={index} className="message__mention">
            {segment.text}
          </span>
        ) : (
          <EmojiText key={index} text={segment.text} catalog={catalog} />
        ),
      )}
      {message.editedAt ? (
        <span className="message__edited"> (editado)</span>
      ) : null}
    </p>
  );
}

export function ReactionGlyph({
  emoji,
  catalog,
}: {
  emoji: ReactionEmoji;
  catalog: Catalog;
}) {
  const custom = emoji.kind === 'custom' ? catalog.get(emoji.id) : undefined;
  return custom ? (
    <img className="message__emoji" src={custom.imageUrl} alt="" />
  ) : (
    <span>{reactionLabel(emoji)}</span>
  );
}

type ReactionsProps = {
  reactions: readonly ChannelReaction[];
  catalog: Catalog;
  disabled: boolean;
  onToggle: (emoji: ReactionEmoji) => void;
};

/** Reaction chips; pressing one adds or removes the user's own reaction. */
export function Reactions(props: ReactionsProps) {
  const visible = props.reactions.filter((reaction) => reaction.count > 0);
  if (visible.length === 0) return null;
  return (
    <div className="message__reactions">
      {visible.map((reaction) => (
        <motion.button
          key={reactionKey(reaction.emoji)}
          type="button"
          layout
          className={`reaction ${reaction.reactedByMe ? 'is-mine' : ''}`}
          aria-pressed={reaction.reactedByMe}
          aria-label={`${reactionLabel(reaction.emoji)}, ${reaction.count}`}
          disabled={props.disabled}
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          whileTap={{ scale: 0.88 }}
          transition={spring('bouncy')}
          onClick={() => props.onToggle(reaction.emoji)}
        >
          <ReactionGlyph emoji={reaction.emoji} catalog={props.catalog} />
          {/* Re-keying the count replays its pop on every change. */}
          <motion.span
            key={reaction.count}
            initial={{ y: -6, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
          >
            {reaction.count}
          </motion.span>
        </motion.button>
      ))}
    </div>
  );
}

/**
 * Attachment bytes as an object URL. Attachment content is served only to an
 * authenticated request, so an `<img src>` pointing at the Gateway would fail;
 * the adapter fetches with the Bearer token and the URL is revoked on unmount.
 */
function useAttachmentUrl(attachment: MessageAttachment, enabled: boolean) {
  const { attachments } = useServices();
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let created: string | undefined;
    attachments
      .download(attachment, controller.signal)
      .then((bytes) => {
        const blob = new Blob([bytes as BlobPart], {
          type: attachment.content_type,
        });
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [attachment, attachments, enabled]);
  return { url, failed };
}

function ImageAttachment({ attachment }: { attachment: MessageAttachment }) {
  const { url, failed } = useAttachmentUrl(attachment, true);
  if (failed) return <FileAttachment attachment={attachment} />;
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="attachment-image">
      <img src={url} alt={attachment.filename} />
    </a>
  ) : (
    <span className="attachment-image attachment-image--loading" role="status">
      Cargando imagen…
    </span>
  );
}

/** A file is fetched only when asked for, then opened in a new tab. */
function FileAttachment({ attachment }: { attachment: MessageAttachment }) {
  const [wanted, setWanted] = useState(false);
  const { url, failed } = useAttachmentUrl(attachment, wanted);
  useEffect(() => {
    if (url) window.open(url, '_blank', 'noopener');
  }, [url]);
  return (
    <button
      type="button"
      className="attachment-file"
      onClick={() => setWanted(true)}
    >
      <Icon name="file" />
      <span>{attachment.filename}</span>
      <small>{failed ? 'No disponible' : fileSize(attachment.size)}</small>
    </button>
  );
}

export function Attachments({
  items,
}: {
  items: readonly MessageAttachment[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="message__attachments">
      {items.map((attachment) =>
        attachment.content_type === 'application/pdf' ? (
          <FileAttachment key={attachment.id} attachment={attachment} />
        ) : (
          <ImageAttachment key={attachment.id} attachment={attachment} />
        ),
      )}
    </div>
  );
}
