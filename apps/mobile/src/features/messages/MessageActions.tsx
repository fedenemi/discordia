import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { DirectMessageAction } from '../directMessages/DirectSession';
import { useEffect, useState } from 'react';
import { ReactionChoices } from './MessageReactions';
import { ActionToast } from '../../components/ui/ActionToast';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import {
  type ChannelMessage,
  type ProfileSummary,
  type useModerationReportSubmission,
  useChannelMessages,
} from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Sheet } from '../../components/ui/Sheet';
import { Icon, IconButton, type IconName } from '../../components/ui/Icon';
import { theme } from '../../components/ui/theme';
import { ServerButton } from '../servers/ServerControls';

type Conversation = ReturnType<typeof useChannelMessages>;

export function MessageActions({
  message,
  conversation,
  contactAvailable = false,
  reportAvailable = false,
}: {
  message: ChannelMessage;
  conversation: Conversation;
  contactAvailable?: boolean;
  reportAvailable?: boolean;
}) {
  const editable = message.own && conversation.canEdit;
  const removable =
    (message.own || conversation.canManageMessages) && conversation.canDelete;
  const contact = !message.own && contactAvailable;
  const react = conversation.canReact;
  if (
    conversation.editing ||
    (!editable && !removable && !contact && !react && !reportAvailable && message.own)
  )
    return null;
  return (
    <View style={styles.trigger}>
      <IconButton
        icon="more"
        label={`Acciones del mensaje ${message.sequence}`}
        disabled={
          conversation.sending || Boolean(conversation.editing || conversation.deleting)
        }
        onPress={() =>
          conversation.openMessageActions(
            message,
            contact || react || reportAvailable || !message.own,
          )
        }
      />
    </View>
  );
}

function MessageOptions({
  conversation,
  manageContact,
  authorProfiles,
  report,
}: {
  conversation: Conversation;
  manageContact?: (message: ChannelMessage) => void;
  authorProfiles?: ReadonlyMap<string, ProfileSummary>;
  report?: ReturnType<typeof useModerationReportSubmission>;
}) {
  const [choosing, setChoosing] = useState(false);
  const message = conversation.messages.find(
    item => item.id === conversation.actionMessageId,
  );
  if (!message) return null;
  return (
    <Sheet
      title={choosing ? 'Reaccionar' : 'Mensaje'}
      close={() => {
        setChoosing(false);
        conversation.closeMessageActions();
      }}>
      {choosing ? (
        <ReactionChoices
          message={message}
          conversation={conversation}
          close={() => {
            setChoosing(false);
            conversation.closeMessageActions();
          }}
        />
      ) : (
        conversation.canReact && (
          <MenuItem icon="more" label="Reaccionar" onPress={() => setChoosing(true)} />
        )
      )}
      <Text numberOfLines={3} style={styles.preview}>
        {message.content}
      </Text>
      {message.own && conversation.canEdit && (
        <MenuItem
          icon="edit"
          label="Editar mensaje"
          onPress={() => conversation.startEdit(message)}
        />
      )}
      {(message.own || conversation.canManageMessages) && conversation.canDelete && (
        <MenuItem
          icon="trash"
          danger
          label="Eliminar mensaje"
          onPress={() => conversation.startDelete(message)}
        />
      )}
      {!message.own && (
        <DirectMessageAction
          label="Mensaje directo"
          recipient={{
            userId: message.authorId,
            name: authorProfiles?.get(message.authorId)?.displayName ?? 'Miembro',
            avatarUrl: authorProfiles?.get(message.authorId)?.avatarUrl,
          }}
        />
      )}
      {!message.own && manageContact && (
        <MenuItem
          icon="user"
          label="Bloquear o desbloquear usuario"
          onPress={() => {
            conversation.closeMessageActions();
            manageContact(message);
          }}
        />
      )}
      {!message.own && report?.available && (
        <>
          <MenuItem
            icon="warning"
            label="Reportar mensaje"
            onPress={() => {
              conversation.closeMessageActions();
              report.select(
                {
                  type: 'message',
                  channelId: message.channelId,
                  messageId: message.id,
                },
                `el mensaje de ${authorProfiles?.get(message.authorId)?.displayName ?? 'este usuario'}`,
              );
            }}
          />
          <MenuItem
            icon="user"
            label="Reportar usuario"
            onPress={() => {
              conversation.closeMessageActions();
              report.select(
                { type: 'user', userId: message.authorId },
                `al usuario ${authorProfiles?.get(message.authorId)?.displayName ?? message.authorId}`,
              );
            }}
          />
        </>
      )}
    </Sheet>
  );
}

function MenuItem({
  icon,
  label,
  danger,
  onPress,
}: {
  icon: IconName;
  label: string;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.item}>
      <Icon name={icon} color={danger ? theme.colors.danger : theme.colors.text} />
      <Text style={[styles.itemText, danger && { color: theme.colors.danger }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Dismissal always passes through Shared, which fences pending deletion. */
export function MessageDialogs({
  conversation,
  manageContact,
  authorProfiles,
  report,
}: {
  conversation: Conversation;
  manageContact?: (message: ChannelMessage) => void;
  authorProfiles?: ReadonlyMap<string, ProfileSummary>;
  report?: ReturnType<typeof useModerationReportSubmission>;
}) {
  const selected = conversation.deleting;
  if (report?.selected) return <MessageReportSheet state={report} />;
  if (!selected)
    return (
      <MessageOptions
        conversation={conversation}
        manageContact={manageContact}
        authorProfiles={authorProfiles}
        report={report}
      />
    );
  return (
    <Sheet
      title="Eliminar mensaje"
      close={conversation.cancelDelete}
      locked={selected.pending}>
      <Text style={styles.copy}>Se eliminará para todos y no se podrá recuperar.</Text>
      {Boolean(selected.error) && <ActionToast message={selected.error} />}
      <View style={styles.actions}>
        <ServerButton
          title="Cancelar"
          disabled={selected.pending}
          onPress={conversation.cancelDelete}
        />
        <ServerButton
          title={selected.pending ? 'Eliminando…' : 'Eliminar'}
          destructive
          disabled={!conversation.canConfirmDelete}
          onPress={() => void conversation.confirmDelete()}
        />
      </View>
    </Sheet>
  );
}

function MessageReportSheet({
  state,
}: {
  state: ReturnType<typeof useModerationReportSubmission>;
}) {
  const selected = state.selected!;
  useEffect(() => {
    const message = state.busy
      ? 'Enviando reporte.'
      : (state.error?.message ?? state.notice);
    if (message) AccessibilityInfo.announceForAccessibility(message);
  }, [state.busy, state.error, state.notice]);
  return (
    <Sheet title="Confirmar reporte" close={state.cancel} locked={state.busy}>
      <Text style={styles.copy}>
        Reportarás {selected.label}. Los moderadores recibirán identificadores confirmados
        por el servidor, no una copia local del contenido.
      </Text>
      <TextInput
        accessibilityLabel="Motivo del reporte"
        accessibilityHint="Obligatorio, hasta 500 caracteres"
        multiline
        editable={!state.busy && !state.uncertain}
        value={state.reason}
        onChangeText={state.setReason}
        style={styles.reason}
        placeholder="Describí el comportamiento inapropiado"
        placeholderTextColor={theme.colors.muted}
      />
      {Boolean(state.validationError || state.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {state.validationError ?? state.error?.message}
        </Text>
      )}
      {state.uncertain && (
        <Text accessibilityLiveRegion="polite" style={styles.copy}>
          El resultado es incierto. No se enviará otra solicitud salvo que elijas
          reintentar este mismo reporte.
        </Text>
      )}
      <View style={styles.actions}>
        <ServerButton title="Cerrar" disabled={state.busy} onPress={state.cancel} />
        <ServerButton
          title={
            state.busy
              ? 'Enviando…'
              : state.uncertain
                ? 'Reintentar el mismo reporte'
                : 'Enviar reporte'
          }
          disabled={state.busy || (!state.uncertain && Boolean(state.validationError))}
          onPress={() => void (state.uncertain ? state.retry() : state.submit())}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  trigger: { position: 'absolute', right: -8, top: 0 },
  preview: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
    borderLeftWidth: 2,
    borderColor: theme.colors.border,
    paddingLeft: 12,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: theme.colors.raised,
  },
  itemText: { color: theme.colors.text, fontSize: 15, fontWeight: '600' },
  copy: { color: theme.colors.muted, fontSize: 15, lineHeight: 22 },
  error: { color: theme.colors.danger, fontSize: 14 },
  reason: {
    minHeight: 120,
    padding: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 10,
    backgroundColor: theme.colors.input,
    color: theme.colors.text,
    fontSize: 16,
    lineHeight: 23,
    textAlignVertical: 'top',
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
});
