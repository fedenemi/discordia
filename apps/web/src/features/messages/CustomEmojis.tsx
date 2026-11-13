import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  customEmojiSegments,
  reactionLabel,
  type CustomEmoji,
  type ReactionEmoji,
} from '@discordia/shared';

/** The current server's catalog, indexed by id. Empty outside a server channel,
 * so every token then falls back to its readable `:name:` text.
 */
export const CustomEmojiCatalogContext = createContext<
  ReadonlyMap<string, CustomEmoji>
>(new Map());

export function useCustomEmojiCatalog() {
  return useContext(CustomEmojiCatalogContext);
}

function EmojiImage({ emoji }: { emoji: CustomEmoji }) {
  return (
    <img
      className="custom-emoji"
      src={emoji.imageUrl}
      alt={`:${emoji.name}:`}
      title={`:${emoji.name}:`}
      width={22}
      height={22}
    />
  );
}

/** Render plain message text, replacing known custom emoji tokens with images. */
export function EmojiText({ text }: { text: string }) {
  const catalog = useCustomEmojiCatalog();
  return (
    <>
      {customEmojiSegments(text, catalog).map((segment, index) =>
        segment.kind === 'emoji' ? (
          <EmojiImage key={index} emoji={segment.emoji} />
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** Reaction glyph: Unicode as text, a known custom emoji as an image, otherwise `:name:`. */
export function ReactionGlyph({ emoji }: { emoji: ReactionEmoji }) {
  const catalog = useCustomEmojiCatalog();
  const custom = emoji.kind === 'custom' ? catalog.get(emoji.id) : undefined;
  return custom ? <EmojiImage emoji={custom} /> : <>{reactionLabel(emoji)}</>;
}

/** Composer picker for the current server's emojis. It only inserts a token;
 * normal typing in the composer is unchanged.
 */
export function ComposerEmojiPicker({
  disabled,
  onOpen,
  onSelect,
}: {
  disabled?: boolean;
  onOpen: () => void;
  onSelect: (emoji: CustomEmoji) => void;
}) {
  const catalog = useCustomEmojiCatalog();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [open]);
  if (!catalog.size) return null;
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="composer-emoji-picker">
      <button
        ref={trigger}
        type="button"
        className="composer-emoji-trigger"
        aria-label="Insertar emoji personalizado"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <span aria-hidden="true">☺</span>
      </button>
      {open && (
        <div
          ref={list}
          role="group"
          aria-label="Emojis del servidor"
          className="composer-emoji-list"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            }
          }}
        >
          {[...catalog.values()].map((emoji) => (
            <button
              key={emoji.id}
              type="button"
              aria-label={`Insertar :${emoji.name}:`}
              onClick={() => {
                setOpen(false);
                onSelect(emoji);
              }}
            >
              <EmojiImage emoji={emoji} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
