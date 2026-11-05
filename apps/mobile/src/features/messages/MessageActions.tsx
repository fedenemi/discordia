import { DirectMessageAction } from '../directMessages/DirectSession';
import { useState } from 'react';
import { ReactionChoices } from './MessageReactions';
import { ActionToast } from '../../components/ui/ActionToast';
import { StyleSheet, Text, View } from 'react-native';
import {
  type ChannelMessage,
  type ProfileSummary,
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
}: {
  message: ChannelMessage;
  conversation: Conversation;
  contactAvailable?: boolean;
}) {
  const editable = message.own && conversation.canEdit;
  const removable =
    (message.own || conversation.canManageMessages) && conversation.canDelete;
  const contact = !message.own && contactAvailable;
  const react = conversation.canReact;
  if (
    conversation.editing ||
    (!editable && !removable && !contact && !react && message.own)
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
          conversation.openMessageActions(message, contact || react || !message.own)
        }
      />
    </View>
  );
}

function MessageOptions({
  conversation,
  manageContact,
  authorProfiles,
}: {
  conversation: Conversation;
  manageContact?: (message: ChannelMessage) => void;
  authorProfiles?: ReadonlyMap<string, ProfileSummary>;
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
}: {
  conversation: Conversation;
  manageContact?: (message: ChannelMessage) => void;
  authorProfiles?: ReadonlyMap<string, ProfileSummary>;
}) {
  const selected = conversation.deleting;
  if (!selected)
    return (
      <MessageOptions
        conversation={conversation}
        manageContact={manageContact}
        authorProfiles={authorProfiles}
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
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
});
