import { createContext, useContext } from 'react';
import { Image, ScrollView, StyleSheet, Text } from 'react-native';
import {
  customEmojiSegments,
  reactionLabel,
  type CustomEmoji,
  type ReactionEmoji,
} from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';

/** The current server's catalog, indexed by id. Without it, tokens fall back to `:name:`. */
export const CustomEmojiCatalogContext = createContext<ReadonlyMap<string, CustomEmoji>>(
  new Map(),
);

export function useCustomEmojiCatalog() {
  return useContext(CustomEmojiCatalogContext);
}

/** Android supports images nested in Text, so emojis stay inline with the message. */
function InlineEmoji({ emoji }: { emoji: CustomEmoji }) {
  return (
    <Image
      accessibilityLabel={`:${emoji.name}:`}
      source={{ uri: emoji.imageUrl }}
      style={styles.inline}
    />
  );
}

export function EmojiText({ text }: { text: string }) {
  const catalog = useCustomEmojiCatalog();
  return (
    <>
      {customEmojiSegments(text, catalog).map((segment, index) =>
        segment.kind === 'emoji' ? (
          <InlineEmoji key={index} emoji={segment.emoji} />
        ) : (
          <Text key={index}>{segment.text}</Text>
        ),
      )}
    </>
  );
}

export function ReactionGlyph({
  emoji,
  style,
}: {
  emoji: ReactionEmoji;
  style?: object;
}) {
  const catalog = useCustomEmojiCatalog();
  const custom = emoji.kind === 'custom' ? catalog.get(emoji.id) : undefined;
  if (custom)
    return (
      <Image
        accessible={false}
        source={{ uri: custom.imageUrl }}
        style={styles.reaction}
      />
    );
  return <Text style={style}>{reactionLabel(emoji)}</Text>;
}

/** Composer toggle for the server emoji list. Hidden when the catalog is empty. */
export function ComposerEmojiTrigger({
  open,
  disabled,
  onToggle,
}: {
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const catalog = useCustomEmojiCatalog();
  if (!catalog.size) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Insertar emoji personalizado"
      accessibilityState={{ disabled: Boolean(disabled), expanded: open }}
      disabled={disabled}
      style={styles.trigger}
      onPress={onToggle}>
      <Text style={styles.triggerText}>☺</Text>
    </Pressable>
  );
}

/** Rendered in normal flow above the composer row: Android does not deliver
 * touches to absolutely positioned children outside their parent's bounds.
 * Selecting inserts a token; typing in the composer is unchanged.
 */
export function ComposerEmojiList({
  onSelect,
}: {
  onSelect: (emoji: CustomEmoji) => void;
}) {
  const catalog = useCustomEmojiCatalog();
  if (!catalog.size) return null;
  return (
    <ScrollView
      horizontal
      accessibilityLabel="Emojis del servidor"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}>
      {[...catalog.values()].map(emoji => (
        <Pressable
          key={emoji.id}
          accessibilityRole="button"
          accessibilityLabel={`Insertar :${emoji.name}:`}
          style={styles.choice}
          onPress={() => onSelect(emoji)}>
          <Image source={{ uri: emoji.imageUrl }} style={styles.reaction} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  inline: { width: 22, height: 22, resizeMode: 'contain' },
  reaction: { width: 24, height: 24, resizeMode: 'contain' },
  list: { gap: 6, paddingVertical: 6 },
  choice: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: theme.colors.raised,
  },
  trigger: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  triggerText: { color: theme.colors.text, fontSize: 22 },
});
