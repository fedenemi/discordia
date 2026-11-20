import {
  channelReactionOptions,
  reactionKey,
  reactionLabel,
  useModerationReportSubmission,
  type ChannelMessage,
  type CustomEmoji,
  type ReactionEmoji,
} from '@discordia/shared';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import { Image, ScrollView, StyleSheet, View } from 'react-native';

import { Button, Field, PressableScale } from '../../design/primitives';
import { Sheet, SheetAction } from '../../design/Sheet';
import { Text, TextInput } from '../../design/text';
import { useTheme } from '../../design/theme';
import { haptic } from '../../platform/haptics';
import { moderationAdapter } from '../../platform/services';
import type { Chat } from './Composer';

type QuickReactionsProps = {
  message: ChannelMessage;
  emojis: readonly CustomEmoji[];
  onPick: (emoji: ReactionEmoji) => void;
};

/** Horizontal strip of the common emojis followed by this server's own. */
function QuickReactions({ message, emojis, onPick }: QuickReactionsProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const images = new Map(emojis.map(emoji => [emoji.id, emoji.imageUrl]));
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: spacing.sm, paddingVertical: spacing.xs }}>
      {channelReactionOptions(message.reactions, emojis).map(emoji => (
        <PressableScale
          key={reactionKey(emoji)}
          accessibilityRole="button"
          accessibilityLabel={`Reaccionar con ${reactionLabel(emoji)}`}
          onPress={() => onPick(emoji)}
          style={[
            styles.quick,
            { borderRadius: radius.pill, backgroundColor: colors.surface1 },
          ]}>
          {emoji.kind === 'custom' && images.get(emoji.id) ? (
            <Image source={{ uri: images.get(emoji.id) }} style={styles.quickImage} />
          ) : (
            <Text style={{ fontSize: fontSize('heading') }}>{reactionLabel(emoji)}</Text>
          )}
        </PressableScale>
      ))}
    </ScrollView>
  );
}

type ActionsProps = {
  message: ChannelMessage | undefined;
  chat: Chat;
  emojis: readonly CustomEmoji[];
  canReport: boolean;
  onClose: () => void;
  onReport: (message: ChannelMessage) => void;
};

/**
 * Long-press menu of a message. Each entry appears only when the shared hook
 * says the action can run now (connected, history loaded, nothing else in
 * flight); the server still authorises every write.
 */
export function MessageActionsSheet(props: ActionsProps) {
  const { message, chat, onClose } = props;
  const live = message && !message.deletedAt;
  const editable = live && message.own && message.content !== null && chat.canEdit;
  const removable = live && (message.own || chat.canManageMessages) && chat.canDelete;
  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Sheet open={Boolean(message)} title="Mensaje" onClose={onClose}>
      {message && live && chat.canReact ? (
        <QuickReactions
          message={message}
          emojis={props.emojis}
          onPick={emoji => {
            haptic('tap');
            run(() => void chat.reactToMessage(message.id, emoji))();
          }}
        />
      ) : null}
      {message && editable ? (
        <SheetAction
          icon="edit"
          label="Editar"
          onPress={run(() => chat.startEdit(message))}
        />
      ) : null}
      {message && live && message.content ? (
        <SheetAction
          icon="copy"
          label="Copiar texto"
          onPress={run(() => void Clipboard.setStringAsync(message.content ?? ''))}
        />
      ) : null}
      {message && live && !message.own && props.canReport ? (
        <SheetAction
          icon="flag"
          label="Reportar mensaje"
          onPress={run(() => props.onReport(message))}
        />
      ) : null}
      {message && removable ? (
        <SheetAction
          icon="trash"
          tone="danger"
          label="Eliminar"
          onPress={run(() => chat.startDelete(message))}
        />
      ) : null}
    </Sheet>
  );
}

/**
 * Confirmation for a deletion the shared hook has already selected. A lost
 * acknowledgement leaves the sheet open in a recovering state rather than
 * resending: deleting twice would turn a success into a confusing "not found".
 */
export function DeleteMessageSheet({ chat }: { chat: Chat }) {
  const { colors } = useTheme();
  const deleting = chat.deleting;
  return (
    <Sheet open={Boolean(deleting)} title="Eliminar mensaje" onClose={chat.cancelDelete}>
      <Text style={{ color: colors.text }}>
        El mensaje se borra para todos. Esta acción no se puede deshacer.
      </Text>
      {deleting?.error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {deleting.error}
        </Text>
      ) : null}
      <Button
        variant="danger"
        label="Eliminar"
        busy={deleting?.pending || deleting?.recovering}
        disabled={!chat.canConfirmDelete}
        onPress={() => void chat.confirmDelete()}
      />
      <Button variant="ghost" label="Cancelar" onPress={chat.cancelDelete} />
    </Sheet>
  );
}

export type Report = ReturnType<typeof useModerationReportSubmission>;

/** One report command per server; the request id is fixed when a target is chosen. */
export function useMessageReport(serverId: string, refreshNavigation: () => void) {
  return useModerationReportSubmission(
    serverId,
    moderationAdapter,
    Crypto.randomUUID,
    refreshNavigation,
  );
}

/**
 * Reason form for reporting a message to the server's moderators. After an
 * uncertain result the same request is retried explicitly, never automatically.
 */
export function ReportMessageSheet({ report }: { report: Report }) {
  const { colors } = useTheme();
  const problem =
    report.error?.message ??
    (report.duplicate ? 'Ya reportaste este mensaje.' : undefined);
  return (
    <Sheet
      open={Boolean(report.selected)}
      title="Reportar mensaje"
      onClose={report.cancel}>
      <Text style={{ color: colors.textMuted }}>
        Contale a la moderación del servidor qué pasa con este mensaje.
      </Text>
      <Field
        label="Motivo"
        value={report.reason}
        onChangeText={report.setReason}
        multiline
        maxLength={500}
        error={report.reason ? report.validationError : undefined}
      />
      {problem ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {problem}
        </Text>
      ) : null}
      <Button
        label={report.uncertain ? 'Reintentar' : 'Enviar reporte'}
        busy={report.busy}
        disabled={Boolean(report.validationError)}
        onPress={() => void report.submit()}
      />
      <Button variant="ghost" label="Cancelar" onPress={report.cancel} />
    </Sheet>
  );
}

function EditActions({ chat }: { chat: Chat }) {
  const { spacing } = useTheme();
  return (
    <View style={[styles.row, { gap: spacing.sm }]}>
      <View style={styles.fill}>
        <Button variant="ghost" label="Cancelar" onPress={chat.cancelEdit} />
      </View>
      <View style={styles.fill}>
        <Button
          label="Guardar"
          busy={chat.editing?.saving}
          disabled={!chat.canSaveEdit}
          onPress={() => void chat.saveEdit()}
        />
      </View>
    </View>
  );
}

/**
 * Replaces the composer while one of the user's messages is being edited. The
 * draft lives in the shared hook, separate from the new-message draft, so
 * cancelling an edit never loses what was being written.
 */
export function EditBar({ chat }: { chat: Chat }) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const editing = chat.editing;
  if (!editing) return null;
  return (
    <View
      style={{
        gap: spacing.sm,
        padding: spacing.sm,
        backgroundColor: colors.surface1,
        borderTopWidth: 2,
        borderTopColor: colors.accent,
      }}>
      <Text style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
        Editando mensaje
      </Text>
      <TextInput
        accessibilityLabel="Texto del mensaje"
        multiline
        autoFocus
        value={editing.draft}
        onChangeText={chat.setEditDraft}
        style={{
          maxHeight: 120,
          padding: spacing.sm,
          borderRadius: radius.md,
          color: colors.textStrong,
          backgroundColor: colors.surface0,
          fontSize: fontSize('body'),
        }}
      />
      {editing.error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {editing.error}
        </Text>
      ) : null}
      <EditActions chat={chat} />
    </View>
  );
}

const styles = StyleSheet.create({
  quick: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  quickImage: { width: 26, height: 26 },
  row: { flexDirection: 'row' },
  fill: { flex: 1 },
});
