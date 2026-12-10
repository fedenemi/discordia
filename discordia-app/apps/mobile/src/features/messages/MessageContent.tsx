import {
  customEmojiSegments,
  messageMentionSegments,
  useActionToasts,
  type ChannelMessage,
  type CustomEmoji,
  type MessageAttachment,
} from '@discordia/shared';
import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { Icon } from '../../design/icons';
import { PressableScale, Skeleton } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { attachmentFileUri, openAttachment } from '../../platform/attachmentFiles';
import { isImageAttachment, sizeLabel } from './messageModel';

export type RenderContext = Readonly<{
  /** Display names keyed by `mentionKey`; a missing name falls back to the id. */
  mentionNames: ReadonlyMap<string, string>;
  /** The current server's emoji catalog, by id. */
  emojis: ReadonlyMap<string, CustomEmoji>;
}>;

const EMOJI_SIZE = 20;

function EmojiImage({ uri, label }: { uri: string; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Text>{label}</Text>;
  return (
    <Image
      accessibilityLabel={label}
      source={{ uri }}
      style={styles.emoji}
      onError={() => setFailed(true)}
    />
  );
}

/** Plain text with this server's custom emoji tokens drawn as images. */
function EmojiText({ text, emojis }: { text: string; emojis: RenderContext['emojis'] }) {
  return customEmojiSegments(text, emojis).map((segment, index) =>
    segment.kind === 'emoji' ? (
      <EmojiImage key={index} uri={segment.emoji.imageUrl} label={segment.text} />
    ) : (
      <Text key={index}>{segment.text}</Text>
    ),
  );
}

type TextProps = { message: ChannelMessage; context: RenderContext };

/**
 * Message body. Only mentions the server approved for this message are
 * highlighted; any other `@` text stays plain, so a typed token can never look
 * like a notification that was not sent.
 */
export function MessageText({ message, context }: TextProps) {
  const { colors, radius, fontSize } = useTheme();
  if (message.content === null || !message.content) return null;
  return (
    <Text selectable style={{ color: colors.text, fontSize: fontSize('body') }}>
      {messageMentionSegments(message, context.mentionNames).map((segment, index) =>
        segment.kind === 'mention' ? (
          <Text
            key={index}
            style={{
              color: colors.accent,
              backgroundColor: colors.surface3,
              borderRadius: radius.sm,
              fontWeight: '700',
            }}>
            {segment.text}
          </Text>
        ) : (
          <EmojiText key={index} text={segment.text} emojis={context.emojis} />
        ),
      )}
      {message.editedAt ? (
        <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
          {' (editado)'}
        </Text>
      ) : null}
    </Text>
  );
}

/** Download state for one attachment's local copy. */
function useAttachmentUri(reference: MessageAttachment, enabled: boolean) {
  const [state, setState] = useState<{ uri?: string; failed: boolean }>({
    failed: false,
  });
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    attachmentFileUri(reference, controller.signal).then(
      uri => !controller.signal.aborted && setState({ uri, failed: false }),
      () => !controller.signal.aborted && setState({ failed: true }),
    );
    return () => controller.abort();
  }, [enabled, reference]);
  return state;
}

function ImageAttachment({ reference }: { reference: MessageAttachment }) {
  const { colors, radius } = useTheme();
  const publish = useActionToasts()?.publish;
  const { uri, failed } = useAttachmentUri(reference, true);
  const [brokenUri, setBrokenUri] = useState<string>();
  if (failed || (uri && brokenUri === uri)) {
    return <FileChip reference={reference} note="No se pudo cargar" />;
  }
  if (!uri) return <Skeleton width={180} height={120} />;
  return (
    <PressableScale
      accessibilityRole="imagebutton"
      accessibilityLabel={`Imagen ${reference.filename}`}
      onPress={() =>
        void openAttachment(reference)
          .then(saved => {
            if (saved) publish?.('Archivo guardado.');
          })
          .catch(() => publish?.('No pudimos guardar el archivo.', 'error'))
      }>
      <Image
        source={{ uri }}
        resizeMode="cover"
        onError={() => setBrokenUri(uri)}
        style={[
          styles.image,
          { borderRadius: radius.md, backgroundColor: colors.surface3 },
        ]}
      />
    </PressableScale>
  );
}

function FileChip({ reference, note }: { reference: MessageAttachment; note?: string }) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const publish = useActionToasts()?.publish;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function open() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (await openAttachment(reference)) publish?.('Archivo guardado.');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const detail = failed
    ? 'No se pudo abrir. Tocá para reintentar.'
    : busy
      ? 'Descargando…'
      : (note ?? sizeLabel(reference.size));
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`Abrir ${reference.filename}`}
      onPress={() => void open()}
      style={[
        styles.chip,
        {
          gap: spacing.sm,
          padding: spacing.sm,
          borderRadius: radius.md,
          backgroundColor: colors.surface3,
        },
      ]}>
      <Icon name="file" size={22} color={colors.accent} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} style={{ color: colors.textStrong, fontWeight: '600' }}>
          {reference.filename}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
          {detail}
        </Text>
      </View>
    </PressableScale>
  );
}

/** Images inline, everything else as a chip that opens in another app. */
export function MessageAttachments({
  message,
}: {
  /** Channel and direct messages both carry these two fields. */
  message: Pick<ChannelMessage, 'attachments' | 'deletedAt'>;
}) {
  const { spacing } = useTheme();
  const attachments = message.attachments ?? [];
  if (attachments.length === 0 || message.deletedAt) return null;
  return (
    <View style={{ gap: spacing.xs, marginTop: spacing.xs, alignItems: 'flex-start' }}>
      {attachments.map(reference =>
        isImageAttachment(reference.content_type) ? (
          <ImageAttachment key={reference.id} reference={reference} />
        ) : (
          <FileChip key={reference.id} reference={reference} />
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  emoji: { width: EMOJI_SIZE, height: EMOJI_SIZE },
  image: { width: 220, height: 150 },
  chip: { flexDirection: 'row', alignItems: 'center', maxWidth: 260 },
});
