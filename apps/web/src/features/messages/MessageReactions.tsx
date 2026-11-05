import {
  channelReactionOptions,
  type ChannelMessage,
  useChannelMessages,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';

type Conversation = ReturnType<typeof useChannelMessages>;
type Props = { message: ChannelMessage; conversation: Conversation };

export function MessageReactions({ message, conversation }: Props) {
  if (!message.reactions?.length) return null;
  return (
    <div className="message-reactions">
      {message.reactions?.map((reaction) => (
        <button
          key={reaction.emoji.value}
          type="button"
          className="message-reaction"
          aria-pressed={reaction.reactedByMe}
          aria-label={`${reaction.emoji.value}, ${reaction.count} reacciones${reaction.reactedByMe ? ', tu reacción' : ''}`}
          aria-disabled={!conversation.canReact}
          onClick={() => {
            if (conversation.canReact)
              void conversation.reactToMessage(message.id, reaction.emoji);
          }}
        >
          {reaction.emoji.value} {reaction.count}
        </button>
      ))}
    </div>
  );
}

export function ReactionPicker({ message, conversation }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open)
      picker.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return (
    <div className="message-reaction-picker">
      <button
        ref={trigger}
        type="button"
        className="message-actions-button message-action-react"
        aria-label={`Reaccionar al mensaje ${message.sequence}`}
        aria-expanded={open}
        aria-disabled={!conversation.canReact}
        onClick={() => {
          if (conversation.canReact) setOpen(!open);
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 13a8 8 0 1 1-9-9M8 10h.01M14 10h.01M8 14c1.8 2 4.2 2 6 0M18 3v6M15 6h6" />
        </svg>
      </button>
      {open && (
        <div
          ref={picker}
          role="group"
          aria-label="Elegí una reacción"
          className="reaction-picker"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            } else if (
              ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(
                event.key,
              )
            ) {
              event.preventDefault();
              const buttons = [
                ...event.currentTarget.querySelectorAll('button'),
              ];
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const delta =
                event.key === 'ArrowRight' || event.key === 'ArrowDown'
                  ? 1
                  : -1;
              buttons[
                (index + delta + buttons.length) % buttons.length
              ]?.focus();
            }
          }}
        >
          {channelReactionOptions(message.reactions).map((emoji) => (
            <button
              type="button"
              key={emoji.value}
              aria-label={`Reaccionar con ${emoji.value}`}
              onClick={() => {
                void conversation.reactToMessage(message.id, emoji);
                close();
              }}
            >
              {emoji.value}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
