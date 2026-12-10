import {
  detectMentionTrigger,
  insertCustomEmojiToken,
  useAttachmentDraft,
  useMentionOptions,
  type CustomEmoji,
  type MentionTarget,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import {
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';

import { useServices } from '../../app/SignedIn';
import { Icon } from '../../design/icons';
import { popIn } from '../../design/motion';
import { IconButton } from '../../design/primitives';
import type { Chat } from './MessageRow';
import { prepareFiles } from './timeline';

type Scope = { serverId: string; channelId: string };

type Suggestion = { key: string; label: string; target: MentionTarget };

/**
 * Mention suggestions for the text before the cursor. Users and roles are
 * loaded once per channel and filtered locally; `@everyone` is offered only
 * when the server says this member may use it.
 */
function useSuggestions(scope: Scope, chat: Chat) {
  const { mentionOptions, profileNames } = useServices();
  const composer = chat.mentionComposer;
  const trigger = detectMentionTrigger(composer.text, composer.cursor);
  const query = trigger?.query ?? '';
  const users = useMentionOptions(
    scope.serverId,
    scope.channelId,
    'user',
    mentionOptions,
    profileNames,
    query,
  );
  const roles = useMentionOptions(
    scope.serverId,
    scope.channelId,
    'role',
    mentionOptions,
    undefined,
    query,
  );
  if (!trigger) return { trigger, items: [] as Suggestion[] };
  const everyone: Suggestion[] =
    users.canMentionEveryone && 'everyone'.startsWith(query.toLowerCase())
      ? [{ key: 'everyone', label: 'everyone', target: { kind: 'everyone' } }]
      : [];
  const named = [...users.options, ...roles.options].map((option) => ({
    key: `${option.kind}:${option.targetId}`,
    label: option.label,
    target: { kind: option.kind, targetId: option.targetId },
  }));
  return { trigger, items: [...everyone, ...named].slice(0, 8) };
}

type PickerProps = {
  items: readonly Suggestion[];
  active: number;
  onPick: (item: Suggestion) => void;
};

function MentionPicker({ items, active, onPick }: PickerProps) {
  return (
    <motion.ul
      className="composer__popup"
      role="listbox"
      aria-label="Menciones"
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      {items.map((item, index) => (
        <li
          key={item.key}
          role="option"
          aria-selected={index === active}
          className={index === active ? 'is-active' : ''}
          // Keep focus in the textarea: act on press, before blur.
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(item);
          }}
        >
          @{item.label}
          <small>{item.target.kind === 'role' ? 'Rol' : ''}</small>
        </li>
      ))}
    </motion.ul>
  );
}

function EmojiPicker({
  emojis,
  onPick,
}: {
  emojis: readonly CustomEmoji[];
  onPick: (emoji: CustomEmoji) => void;
}) {
  return (
    <motion.div
      className="composer__popup composer__popup--grid"
      role="menu"
      aria-label="Emojis del servidor"
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      {emojis.length === 0 ? (
        <p>Este servidor todavía no tiene emojis propios.</p>
      ) : (
        emojis.map((emoji) => (
          <button
            key={emoji.id}
            type="button"
            role="menuitem"
            aria-label={`:${emoji.name}:`}
            onClick={() => onPick(emoji)}
          >
            <img src={emoji.imageUrl} alt="" />
          </button>
        ))
      )}
    </motion.div>
  );
}

type Files = ReturnType<typeof useAttachmentDraft>;

function FileChips({ files }: { files: Files }) {
  if (files.files.length === 0) return null;
  return (
    <ul className="composer__files">
      {files.files.map((file, index) => (
        <li key={`${file.filename}-${index}`}>
          <Icon name="file" size={14} />
          <span>{file.filename}</span>
          <button
            type="button"
            aria-label={`Quitar ${file.filename}`}
            disabled={files.busy || files.locked}
            onClick={() => files.remove(index)}
          >
            <Icon name="close" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}

export type ComposerProps = Scope & {
  chat: Chat;
  channelName: string;
  emojis: readonly CustomEmoji[];
  /**
   * Why this member cannot write here (read-only channel or active mute). The
   * composer stays in place, disabled, with this text as its prompt.
   */
  sendNotice?: string;
};

/** Text, selection and submission wiring for the composer's textarea. */
function useComposer(props: ComposerProps) {
  const { chat, serverId, channelId } = props;
  const { attachmentsBase } = useServices();
  const files = useAttachmentDraft(
    `${serverId}:${channelId}`,
    { channel_id: channelId },
    attachmentsBase,
  );
  const suggestions = useSuggestions({ serverId, channelId }, chat);
  const [active, setActive] = useState(0);
  const composer = chat.mentionComposer;

  function submit() {
    if (files.files.length > 0) {
      void files.send(composer.serialized, chat.sendAttachments);
    } else {
      void chat.send();
    }
  }
  function pick(item: Suggestion) {
    const { trigger } = suggestions;
    if (!trigger) return;
    composer.select(item.target, item.label, trigger.start, trigger.end);
    setActive(0);
  }
  function addFiles(list: FileList | null | undefined) {
    const chosen = [...(list ?? [])];
    // Picking, pasting and dropping all pass here, so one check covers them.
    if (chosen.length > 0 && !props.sendNotice) {
      void files.add((signal) => prepareFiles(chosen, signal));
    }
  }
  return { files, suggestions, active, setActive, submit, pick, addFiles };
}

type Model = ReturnType<typeof useComposer>;

/**
 * Keys: with suggestions open the arrows choose and Enter/Tab accept;
 * otherwise Enter sends, Shift+Enter adds a line and ↑ in an empty box edits
 * the user's last message.
 */
function handleKey(event: KeyboardEvent, chat: Chat, model: Model) {
  const { items } = model.suggestions;
  if (items.length > 0) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      model.setActive((model.active + step + items.length) % items.length);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      model.pick(items[Math.min(model.active, items.length - 1)]);
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    model.submit();
  } else if (event.key === 'ArrowUp' && chat.draft === '') {
    const last = [...chat.messages]
      .reverse()
      .find((message) => message.own && !message.deletedAt && message.content);
    if (last) {
      event.preventDefault();
      chat.startEdit(last);
    }
  }
}

/**
 * The message box: text with mention suggestions, the server's emojis, and
 * files added by picking, pasting or dropping. A message with files goes
 * through the attachment draft, which uploads first and then sends.
 */
export function Composer(props: ComposerProps) {
  const { chat, emojis } = props;
  const model = useComposer(props);
  const input = useRef<HTMLTextAreaElement>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const { files, suggestions } = model;
  const blocked = Boolean(props.sendNotice);
  // The draft is hidden while writing is blocked, and so is its error: the
  // notice already says why nothing can be sent.
  const error = (blocked ? '' : chat.draftError) || files.error || chat.error;

  function insertEmoji(emoji: CustomEmoji) {
    const at = input.current?.selectionStart ?? chat.draft.length;
    const next = insertCustomEmojiToken(chat.draft, at, at, emoji);
    chat.setDraft(next.text, next.cursor);
    setEmojiOpen(false);
    input.current?.focus();
  }

  return (
    <div className="composer" {...dropTarget(model)}>
      <AnimatePresence>
        {blocked ? null : suggestions.items.length > 0 ? (
          <MentionPicker
            key="mentions"
            items={suggestions.items}
            active={model.active}
            onPick={model.pick}
          />
        ) : emojiOpen ? (
          <EmojiPicker key="emojis" emojis={emojis} onPick={insertEmoji} />
        ) : null}
      </AnimatePresence>
      <FileChips files={files} />
      <ComposerRow
        {...props}
        model={model}
        input={input}
        emojiOpen={emojiOpen}
        onToggleEmoji={() => setEmojiOpen((open) => !open)}
      />
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Dropping files anywhere on the composer attaches them. */
function dropTarget(model: Model) {
  return {
    onDragOver: (event: DragEvent) => event.preventDefault(),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      model.addFiles(event.dataTransfer.files);
    },
  };
}

type RowProps = ComposerProps & {
  model: Model;
  input: RefObject<HTMLTextAreaElement | null>;
  emojiOpen: boolean;
  onToggleEmoji: () => void;
};

/** Hidden file input behind the attach button. */
function AttachButton({
  model,
  disabled,
}: {
  model: Model;
  disabled: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        label="Adjuntar archivos"
        disabled={disabled || model.files.locked}
        onClick={() => picker.current?.click()}
      >
        <Icon name="attach" />
      </IconButton>
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept="image/jpeg,image/png,image/webp,application/pdf"
        aria-label="Archivos para adjuntar"
        onChange={(event) => {
          model.addFiles(event.target.files);
          event.target.value = '';
        }}
      />
    </>
  );
}

function ComposerRow(props: RowProps) {
  const { chat, channelName, model } = props;
  const blocked = Boolean(props.sendNotice);
  // Writing waits for the live subscription and the first history page.
  const disabled = blocked || chat.status !== 'connected' || !chat.historyReady;
  // A kept draft would cover the notice; it comes back with the permission.
  const draft = blocked ? '' : chat.draft;
  return (
    <div className="composer__row">
      <AttachButton model={model} disabled={disabled} />
      <textarea
        ref={props.input}
        className="composer__input"
        aria-label={`Mensaje para #${channelName}`}
        placeholder={props.sendNotice || `Escribí en #${channelName}`}
        rows={Math.min(8, draft.split('\n').length)}
        value={draft}
        disabled={disabled}
        onChange={(event) =>
          chat.setDraft(event.target.value, event.target.selectionStart)
        }
        onSelect={(event) =>
          chat.mentionComposer.setCursor(event.currentTarget.selectionStart)
        }
        onKeyDown={(event) => handleKey(event, chat, model)}
        onPaste={(event: ClipboardEvent) =>
          model.addFiles(event.clipboardData.files)
        }
      />
      <IconButton
        label="Emojis del servidor"
        active={props.emojiOpen}
        disabled={blocked}
        onClick={props.onToggleEmoji}
      >
        <Icon name="smile" />
      </IconButton>
      <IconButton
        label="Enviar"
        disabled={disabled || chat.sending || model.files.busy}
        onClick={model.submit}
      >
        <Icon name="send" />
      </IconButton>
    </div>
  );
}
