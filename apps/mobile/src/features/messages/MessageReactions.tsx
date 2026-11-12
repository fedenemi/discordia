import {
  channelReactionOptions,
  reactionKey,
  reactionLabel,
  type ChannelMessage,
  useChannelMessages,
} from '@discordia/shared';
import { ReactionGlyph, useCustomEmojiCatalog } from './CustomEmojis';
import { StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';

type Conversation = ReturnType<typeof useChannelMessages>;
export function ReactionChips({
  message,
  conversation,
}: {
  message: ChannelMessage;
  conversation: Conversation;
}) {
  return (
    <View style={styles.row}>
      {message.reactions?.map(reaction => (
        <Pressable
          key={reactionKey(reaction.emoji)}
          accessibilityRole="button"
          accessibilityState={{
            selected: reaction.reactedByMe,
            disabled: !conversation.canReact,
          }}
          accessibilityLabel={`${reactionLabel(reaction.emoji)}, ${reaction.count} reacciones${reaction.reactedByMe ? ', tu reacción' : ''}`}
          disabled={!conversation.canReact}
          style={[styles.chip, reaction.reactedByMe && styles.selected]}
          onPress={() => void conversation.reactToMessage(message.id, reaction.emoji)}>
          <View style={styles.chipContent}>
            <ReactionGlyph emoji={reaction.emoji} style={styles.text} />
            <Text style={styles.text}>{reaction.count}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}
export function ReactionChoices({
  message,
  conversation,
  close,
}: {
  message: ChannelMessage;
  conversation: Conversation;
  close: () => void;
}) {
  const catalog = useCustomEmojiCatalog();
  return (
    <View style={styles.row}>
      {channelReactionOptions(message.reactions, [...catalog.values()]).map(emoji => (
        <Pressable
          key={reactionKey(emoji)}
          accessibilityRole="button"
          accessibilityLabel={`Reaccionar con ${reactionLabel(emoji)}`}
          disabled={!conversation.canReact}
          style={styles.choice}
          onPress={() => {
            close();
            void conversation.reactToMessage(message.id, emoji);
          }}>
          <ReactionGlyph emoji={emoji} style={styles.text} />
        </Pressable>
      ))}
    </View>
  );
}
const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 10,
    backgroundColor: theme.colors.raised,
  },
  chipContent: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  selected: { borderColor: '#a998ff', backgroundColor: '#414068' },
  choice: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: theme.colors.raised,
  },
  text: { color: theme.colors.text, fontSize: 16 },
});
