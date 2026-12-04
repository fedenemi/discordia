import {
  detectMentionTrigger,
  insertCustomEmojiToken,
  useAttachmentDraft,
  useMentionOptions,
  type CustomEmoji,
  type MentionTarget,
  type MentionTrigger,
  type useChannelMessages,
} from '@discordia/shared';
import { useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';

import { Icon, type IconName } from '../../design/icons';
import { PressableScale } from '../../design/primitives';
import { Text, TextInput } from '../../design/text';
import { useTheme } from '../../design/theme';
import { pickAttachmentFiles } from '../../platform/attachmentFiles';
import {
  apiBaseUrl,
  readMentionOptions,
  readProfileNames,
} from '../../platform/services';
import { composerField } from './messageModel';

export type Chat = ReturnType<typeof useChannelMessages>;
type Attachments = ReturnType<typeof useAttachmentDraft>;
type Scope = Readonly<{ serverId: string; channelId: string }>;

const MAX_SUGGESTIONS = 6;

type Suggestion = Readonly<{ key: string; label: string; target: MentionTarget }>;

/**
 * People and roles matching the text after `@`. Users and roles are separate
 * shared readers; `@everyone` is offered only when the server says this member
 * may use it. The list is capped so it never covers the conversation.
 */
function useMentionSuggestions(scope: Scope, trigger: MentionTrigger | null) {
  const query = trigger?.query ?? '';
  const users = useMentionOptions(
    scope.serverId,
    scope.channelId,
    'user',
    readMentionOptions,
    readProfileNames,
    query,
  );
  const roles = useMentionOptions(
    scope.serverId,
    scope.channelId,
    'role',
    readMentionOptions,
    undefined,
    query,
  );
  if (!trigger) return [];
  const everyone: Suggestion[] =
    users.canMentionEveryone && 'everyone'.startsWith(query.toLocaleLowerCase())
      ? [{ key: 'everyone', label: 'everyone', target: { kind: 'everyone' } }]
      : [];
  const named = [...users.options, ...roles.options].map(option => ({
    key: `${option.kind}:${option.targetId}`,
    label: option.label,
    target: { kind: option.kind, targetId: option.targetId } as MentionTarget,
  }));
  return [...everyone, ...named].slice(0, MAX_SUGGESTIONS);
}

function Suggestions({
  items,
  onPick,
}: {
  items: readonly Suggestion[];
  onPick: (item: Suggestion) => void;
}) {
  const { colors, layout, radius, spacing } = useTheme();
  if (items.length === 0) return null;
  return (
    <Animated.View
      entering={FadeInDown.duration(140)}
      exiting={FadeOutDown.duration(100)}
      style={{
        marginHorizontal: spacing.sm,
        borderRadius: radius.md,
        backgroundColor: colors.surface0,
      }}>
      {items.map(item => (
        <PressableScale
          key={item.key}
          accessibilityRole="button"
          accessibilityLabel={`Mencionar a ${item.label}`}
          onPress={() => onPick(item)}
          style={{
            height: layout.nativeRowHeight,
            justifyContent: 'center',
            paddingHorizontal: spacing.md,
          }}>
          <Text numberOfLines={1} style={{ color: colors.textStrong }}>
            <Text style={{ color: colors.accent }}>@</Text>
            {item.label}
            {item.target.kind === 'role' ? '  · rol' : ''}
          </Text>
        </PressableScale>
      ))}
    </Animated.View>
  );
}

function EmojiTray({
  emojis,
  onPick,
}: {
  emojis: readonly CustomEmoji[];
  onPick: (emoji: CustomEmoji) => void;
}) {
  const { colors, spacing } = useTheme();
  if (emojis.length === 0) {
    return (
      <Text style={{ color: colors.textFaint, padding: spacing.sm }}>
        Este servidor todavía no tiene emojis propios.
      </Text>
    );
  }
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: spacing.sm, padding: spacing.sm }}>
      {emojis.map(emoji => (
        <PressableScale
          key={emoji.id}
          accessibilityRole="button"
          accessibilityLabel={`Insertar :${emoji.name}:`}
          onPress={() => onPick(emoji)}>
          <Image source={{ uri: emoji.imageUrl }} style={styles.trayEmoji} />
        </PressableScale>
      ))}
    </ScrollView>
  );
}

function AttachmentChips({ attachments }: { attachments: Attachments }) {
  const { colors, radius, spacing, fontSize } = useTheme();
  if (attachments.files.length === 0) return null;
  return (
    <View style={[styles.chips, { gap: spacing.xs, paddingHorizontal: spacing.sm }]}>
      {attachments.files.map((file, index) => (
        <PressableScale
          key={`${file.sha256}-${index}`}
          accessibilityRole="button"
          accessibilityLabel={`Quitar ${file.filename}`}
          disabled={attachments.locked || attachments.busy}
          onPress={() => attachments.remove(index)}
          style={{
            paddingHorizontal: spacing.sm,
            paddingVertical: spacing.xs,
            borderRadius: radius.pill,
            backgroundColor: colors.surface3,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.xs,
          }}>
          <Text
            numberOfLines={1}
            style={{ color: colors.text, fontSize: fontSize('caption'), maxWidth: 160 }}>
            {file.filename}
          </Text>
          <Icon name="close" size={12} color={colors.textMuted} />
        </PressableScale>
      ))}
    </View>
  );
}

function Tool({
  icon,
  label,
  onPress,
  active = false,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      style={[styles.tool, { opacity: disabled ? 0.4 : 1 }]}>
      <Icon name={icon} size={22} color={active ? colors.accent : colors.textMuted} />
    </PressableScale>
  );
}

/**
 * Text and cursor for the shared mention composer. React Native reports text
 * and selection in separate events, so the cursor after an edit is estimated
 * from the length change and corrected by the selection event that follows.
 */
function useDraftInput(chat: Chat) {
  const cursor = useRef(0);
  return {
    onChangeText(text: string) {
      cursor.current = Math.max(0, cursor.current + text.length - chat.draft.length);
      chat.setDraft(text, cursor.current);
    },
    onSelection(position: number) {
      cursor.current = position;
      chat.mentionComposer.setCursor(position);
    },
    insertEmoji(emoji: CustomEmoji) {
      const at = cursor.current;
      const next = insertCustomEmojiToken(chat.draft, at, at, emoji);
      cursor.current = next.cursor;
      chat.setDraft(next.text, next.cursor);
    },
  };
}

type DraftInputProps = {
  chat: Chat;
  input: ReturnType<typeof useDraftInput>;
  placeholder: string;
  sendNotice?: string;
};

function DraftInput({ chat, input, placeholder, sendNotice }: DraftInputProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const field = composerField(sendNotice, placeholder, chat.draft);
  return (
    <TextInput
      accessibilityLabel="Mensaje"
      multiline
      editable={field.editable}
      value={field.value}
      placeholder={field.placeholder}
      placeholderTextColor={colors.textFaint}
      onChangeText={input.onChangeText}
      onSelectionChange={event => input.onSelection(event.nativeEvent.selection.end)}
      style={[
        styles.input,
        {
          borderRadius: radius.lg,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
          color: colors.textStrong,
          backgroundColor: colors.surface0,
          fontSize: fontSize('body'),
        },
      ]}
    />
  );
}

type BarProps = {
  chat: Chat;
  attachments: Attachments;
  input: ReturnType<typeof useDraftInput>;
  placeholder: string;
  sendNotice?: string;
  tray: boolean;
  onToggleTray: () => void;
};

/** The input row: attach, emoji tray toggle, text and send. */
function ComposerBar({ chat, attachments, input, ...props }: BarProps) {
  const { spacing } = useTheme();
  const blocked = Boolean(props.sendNotice);
  const ready = !blocked && chat.status === 'connected' && chat.historyReady;
  const busy = chat.sending || attachments.busy;
  const hasContent = chat.draft.trim().length > 0 || attachments.files.length > 0;

  function send() {
    if (attachments.files.length === 0) {
      void chat.send();
      return;
    }
    void attachments.send(chat.mentionComposer.serialized, upload =>
      chat.sendAttachments(upload),
    );
  }

  return (
    <View style={[styles.bar, { gap: spacing.xs, paddingHorizontal: spacing.sm }]}>
      <Tool
        icon="attach"
        label="Adjuntar archivos"
        disabled={!ready || attachments.locked || busy}
        onPress={() => void attachments.add(() => pickAttachmentFiles())}
      />
      <Tool
        icon="smile"
        label="Emojis del servidor"
        active={props.tray}
        disabled={blocked}
        onPress={props.onToggleTray}
      />
      <DraftInput
        chat={chat}
        input={input}
        placeholder={props.placeholder}
        sendNotice={props.sendNotice}
      />
      <Tool
        icon="send"
        label="Enviar mensaje"
        active
        disabled={!ready || busy || !hasContent}
        onPress={send}
      />
    </View>
  );
}

type ComposerProps = Scope & {
  chat: Chat;
  emojis: readonly CustomEmoji[];
  placeholder: string;
  /**
   * Why this member cannot write here (read-only channel or active mute). The
   * composer stays in place, disabled, with this text as its prompt.
   */
  sendNotice?: string;
};

/**
 * Message composer: multiline text with mention suggestions, custom emoji
 * insertion and up to five attachments. Sending is refused by the shared hook
 * while the channel is not connected, so the button only reflects that state.
 */
export function Composer(props: ComposerProps) {
  const { chat, emojis, placeholder, sendNotice, ...scope } = props;
  const blocked = Boolean(sendNotice);
  const { colors, spacing } = useTheme();
  const [tray, setTray] = useState(false);
  const input = useDraftInput(chat);
  const attachments = useAttachmentDraft(
    `${scope.serverId}:${scope.channelId}`,
    { channel_id: scope.channelId },
    apiBaseUrl,
  );
  const trigger = detectMentionTrigger(chat.draft, chat.mentionComposer.cursor);
  const suggestions = useMentionSuggestions(scope, trigger);
  // The draft is hidden while writing is blocked, and so is its error: the
  // notice already says why nothing can be sent.
  const problem = (blocked ? '' : chat.draftError) || attachments.error;
  return (
    <View style={{ backgroundColor: colors.surface1, paddingVertical: spacing.xs }}>
      <Suggestions
        items={blocked ? [] : suggestions}
        onPick={item =>
          trigger &&
          chat.mentionComposer.select(item.target, item.label, trigger.start, trigger.end)
        }
      />
      {tray && !blocked ? <EmojiTray emojis={emojis} onPick={input.insertEmoji} /> : null}
      <AttachmentChips attachments={attachments} />
      {problem ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.danger, paddingHorizontal: spacing.md }}>
          {problem}
        </Text>
      ) : null}
      <ComposerBar
        chat={chat}
        attachments={attachments}
        input={input}
        placeholder={placeholder}
        sendNotice={sendNotice}
        tray={tray}
        onToggleTray={() => setTray(open => !open)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'flex-end' },
  input: { flex: 1, minHeight: 40, maxHeight: 120 },
  tool: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap' },
  trayEmoji: { width: 28, height: 28 },
});
