import {
  useAttachmentDraft,
  usePresence,
  usePrivateCallOwner,
  usePrivateCallState,
  type PrivateCallSession,
  type DirectMessage,
  type DirectMessagesViewModel,
  type DirectRecipient,
} from '@discordia/shared';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import {
  BackHandler,
  FlatList,
  KeyboardAvoidingView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';

import { Icon } from '../../design/icons';
import { Avatar, Button, LinkText, PressableScale } from '../../design/primitives';
import { Sheet, SheetAction } from '../../design/Sheet';
import { Text, TextInput } from '../../design/text';
import { useTheme } from '../../design/theme';
import { pickAttachmentFiles } from '../../platform/attachmentFiles';
import { apiBaseUrl } from '../../platform/services';
import { useWorkspaceNavigation } from '../../shell/navigation';
import { MessageAttachments } from '../messages/MessageContent';
import { canSend, connectionNotice, messageActions } from './directModel';

type Props = { dm: DirectMessagesViewModel; recipient: DirectRecipient };

/**
 * Starts a private call with the open conversation. It is disabled while
 * another call exists or the call connection is not ready, and absent until
 * the conversation has an id (a brand-new chat has none before its first
 * message).
 */
function CallButton({
  owner,
  conversationId,
}: {
  owner: PrivateCallSession;
  conversationId: string;
}) {
  const { colors } = useTheme();
  // Subscribing re-renders the button when the call state changes.
  usePrivateCallState(owner);
  const ready = owner.canStart();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel="Llamar"
      accessibilityState={{ disabled: !ready }}
      disabled={!ready}
      hitSlop={8}
      onPress={() => owner.start(conversationId)}>
      <Icon name="phone" size={22} color={ready ? colors.success : colors.textFaint} />
    </PressableScale>
  );
}

/** Back arrow, the recipient (tap for the profile) and their presence. */
function Header({ dm, recipient }: Props) {
  const { colors, spacing } = useTheme();
  const navigation = useWorkspaceNavigation();
  const presence = usePresence([recipient.userId]);
  const calls = usePrivateCallOwner();
  return (
    <View
      style={[
        styles.header,
        { gap: spacing.md, padding: spacing.sm, borderBottomColor: colors.border },
      ]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel="Volver a las conversaciones"
        hitSlop={8}
        onPress={dm.back}>
        <Icon name="back" size={24} color={colors.textMuted} />
      </PressableScale>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Ver perfil de ${recipient.name}`}
        onPress={() => navigation.openProfile(recipient.userId)}
        style={[styles.header, { flex: 1, gap: spacing.sm }]}>
        <Avatar
          name={recipient.name}
          uri={recipient.avatarUrl}
          size={32}
          presence={
            presence.statuses.get(recipient.userId.toLowerCase()) ?? 'unavailable'
          }
        />
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: colors.textStrong, fontWeight: '800' }}>
          {recipient.name}
        </Text>
      </PressableScale>
      {calls && dm.conversationId ? (
        <CallButton owner={calls} conversationId={dm.conversationId} />
      ) : null}
    </View>
  );
}

type BubbleProps = { message: DirectMessage; onActions: () => void };

function Bubble({ message, onActions }: BubbleProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const reduced = useReducedMotion();
  const actionable = messageActions(message).length > 0;
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.duration(160)}>
      <PressableScale
        accessibilityRole="button"
        accessibilityHint={
          actionable ? 'Mantené presionado para ver acciones' : undefined
        }
        delayLongPress={280}
        onLongPress={actionable ? onActions : undefined}
        style={{
          alignSelf: message.own ? 'flex-end' : 'flex-start',
          maxWidth: '86%',
          marginHorizontal: spacing.md,
          marginVertical: 2,
          padding: spacing.sm,
          borderRadius: radius.lg,
          backgroundColor: message.own ? colors.surface3 : colors.surface1,
          opacity: message.pending ? 0.6 : 1,
        }}>
        <Text
          selectable
          style={{
            color: message.deleted ? colors.textFaint : colors.text,
            fontStyle: message.deleted ? 'italic' : 'normal',
          }}>
          {message.content}
          {message.edited && !message.deleted ? (
            <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
              {' (editado)'}
            </Text>
          ) : null}
        </Text>
        <MessageAttachments
          message={{
            attachments: message.attachments,
            deletedAt: message.deleted ? 'deleted' : null,
          }}
        />
      </PressableScale>
    </Animated.View>
  );
}

type ActionsProps = {
  dm: DirectMessagesViewModel;
  message?: DirectMessage;
  onClose: () => void;
  onEdit: (message: DirectMessage) => void;
};

type ActionRowsProps = Required<ActionsProps>;

/** Copy any message; edit or delete your own, the latter after a second tap. */
function ActionRows({ dm, message, onClose, onEdit }: ActionRowsProps) {
  const [confirming, setConfirming] = useState(false);
  const actions = messageActions(message);
  const act = (run: () => void) => () => {
    run();
    onClose();
  };
  if (confirming) {
    return (
      <SheetAction
        icon="trash"
        tone="danger"
        label="Eliminar para los dos"
        onPress={act(() => dm.delete(message.id))}
      />
    );
  }
  return (
    <>
      {actions.includes('copy') ? (
        <SheetAction
          icon="copy"
          label="Copiar texto"
          onPress={act(() => void Clipboard.setStringAsync(message.content))}
        />
      ) : null}
      {actions.includes('edit') ? (
        <SheetAction icon="edit" label="Editar" onPress={act(() => onEdit(message))} />
      ) : null}
      {actions.includes('delete') ? (
        <SheetAction
          icon="trash"
          tone="danger"
          label="Eliminar"
          onPress={() => setConfirming(true)}
        />
      ) : null}
    </>
  );
}

/** Long-press sheet; its body mounts per opening, so confirmation never sticks. */
function ActionsSheet(props: ActionsProps) {
  const { message } = props;
  return (
    <Sheet open={Boolean(message)} title="Mensaje" onClose={props.onClose}>
      {message ? <ActionRows {...props} message={message} /> : null}
    </Sheet>
  );
}

type Editing = { id: string; text: string } | undefined;

type InputProps = Props & {
  editing: Editing;
  onEditing: (editing: Editing) => void;
};

/**
 * What the message box holds and what its button does. While editing it holds
 * the edit instead of the draft, so the unsent draft is untouched when the
 * edit is saved or cancelled. A message with files goes through the attachment
 * draft, which uploads and then sends.
 */
function useDirectComposer({ dm, recipient, editing, onEditing }: InputProps) {
  const files = useAttachmentDraft(
    `direct:${recipient.userId}`,
    { recipient_id: recipient.userId },
    apiBaseUrl,
  );
  const text = editing ? editing.text : dm.draft;
  const ready = editing
    ? editing.text.trim().length > 0
    : canSend({ ...dm, fileCount: files.files.length });

  function submit() {
    if (!ready) return;
    if (editing) {
      dm.edit(editing.id, editing.text.trim());
      onEditing(undefined);
    } else if (files.files.length > 0 && dm.sendAttachments) {
      void files.send(dm.draft, dm.sendAttachments);
    } else {
      dm.send();
    }
  }
  function change(value: string) {
    if (editing) onEditing({ ...editing, text: value });
    else dm.setDraft(value);
  }
  return { files, text, ready, submit, change };
}

type Files = ReturnType<typeof useAttachmentDraft>;

function FileChips({ files }: { files: Files }) {
  const { colors } = useTheme();
  return (
    <>
      {files.files.map((file, index) => (
        <PressableScale
          key={`${file.filename}-${index}`}
          accessibilityRole="button"
          accessibilityLabel={`Quitar ${file.filename}`}
          onPress={() => files.remove(index)}
          style={styles.chip}>
          <Icon name="attach" size={14} color={colors.textMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.textMuted }}>
            {file.filename}
          </Text>
          <Icon name="close" size={14} color={colors.textMuted} />
        </PressableScale>
      ))}
      {files.error ? <Text style={{ color: colors.danger }}>{files.error}</Text> : null}
    </>
  );
}

function AttachButton({ files }: { files: Files }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel="Adjuntar archivos"
      hitSlop={8}
      disabled={files.busy || files.locked}
      onPress={() => void files.add(() => pickAttachmentFiles())}>
      <Icon name="attach" size={22} color={colors.textMuted} />
    </PressableScale>
  );
}

function Composer(props: InputProps) {
  const { dm, recipient, editing } = props;
  const { colors, radius, spacing } = useTheme();
  const model = useDirectComposer(props);
  const { files } = model;
  return (
    <View style={{ gap: spacing.xs, padding: spacing.sm }}>
      {editing ? (
        <LinkText
          label="Editando · Cancelar"
          onPress={() => props.onEditing(undefined)}
        />
      ) : null}
      <FileChips files={files} />
      <View style={[styles.header, { gap: spacing.sm }]}>
        {editing || !dm.sendAttachments ? null : <AttachButton files={files} />}
        <TextInput
          accessibilityLabel={`Mensaje para ${recipient.name}`}
          placeholder={`Mensaje para ${recipient.name}`}
          placeholderTextColor={colors.textFaint}
          multiline
          value={model.text}
          onChangeText={model.change}
          style={[
            styles.input,
            {
              color: colors.textStrong,
              backgroundColor: colors.surface0,
              borderRadius: radius.lg,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            },
          ]}
        />
        <Button
          label={editing ? 'Guardar' : 'Enviar'}
          busy={dm.pending || files.busy}
          disabled={!model.ready}
          onPress={model.submit}
        />
      </View>
    </View>
  );
}

/** Connection state and the session's last problem, with the way out. */
function Strips({ dm }: { dm: DirectMessagesViewModel }) {
  const { colors, spacing, fontSize } = useTheme();
  const notice = connectionNotice(dm.connection);
  const problem = dm.error;
  if (!notice && !problem) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[
        styles.header,
        { gap: spacing.sm, padding: spacing.sm, backgroundColor: colors.surface3 },
      ]}>
      <Text
        style={{
          flex: 1,
          color: problem ? colors.danger : colors.textMuted,
          fontSize: fontSize('caption'),
        }}>
        {problem ?? notice}
      </Text>
      {problem || dm.uncertain ? (
        <PressableScale accessibilityRole="button" hitSlop={8} onPress={dm.retry}>
          <Text style={{ color: colors.accent, fontWeight: '700' }}>Reintentar</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** Android back returns to the conversation list before leaving the tab. */
function useBackToList(back: () => void) {
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => subscription.remove();
  }, [back]);
}

/**
 * One direct conversation. History is inverted so it opens on the newest
 * message; reaching the far end loads older pages. The session's error text
 * already covers a blocked or missing recipient and keeps the draft, so the
 * strip only has to show it and offer the retry.
 */
export function DirectConversation({ dm, recipient }: Props) {
  const { colors, spacing } = useTheme();
  const [selectedId, setSelectedId] = useState<string>();
  const [editing, setEditing] = useState<Editing>();
  // The pane starts below the status bar, which the keyboard frame ignores.
  const insets = useSafeAreaInsets();
  useBackToList(dm.back);
  const newestFirst = [...dm.messages].reverse();
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={insets.top}
      style={styles.fill}>
      <Header dm={dm} recipient={recipient} />
      <FlatList
        inverted
        data={newestFirst}
        keyExtractor={message => message.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingVertical: spacing.sm }}
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (dm.hasMoreHistory && !dm.loadingMore) dm.loadMoreHistory();
        }}
        ListFooterComponent={
          dm.loadingHistory || dm.loadingMore ? (
            <Text style={{ color: colors.textFaint, textAlign: 'center' }}>
              Cargando mensajes…
            </Text>
          ) : null
        }
        renderItem={({ item }) => (
          <Bubble message={item} onActions={() => setSelectedId(item.id)} />
        )}
      />
      <Strips dm={dm} />
      <Composer dm={dm} recipient={recipient} editing={editing} onEditing={setEditing} />
      <ActionsSheet
        dm={dm}
        message={dm.messages.find(message => message.id === selectedId)}
        onClose={() => setSelectedId(undefined)}
        onEdit={message => setEditing({ id: message.id, text: message.content })}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  input: { flex: 1, maxHeight: 120 },
});
