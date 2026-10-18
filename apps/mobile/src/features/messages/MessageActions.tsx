import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { MotionModal as Modal } from '../../components/ui/MotionModal';
import { theme } from '../../components/ui/theme';
import { StyleSheet, Text, View } from 'react-native';
import { type ChannelMessage, useChannelMessages } from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';

type Conversation = ReturnType<typeof useChannelMessages>;

export function MessageActions({
  message,
  conversation,
}: {
  message: ChannelMessage;
  conversation: Conversation;
}) {
  const editable = message.own && conversation.canEdit;
  const removable =
    (message.own || conversation.canManageMessages) && conversation.canDelete;
  if (!editable && !removable) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Acciones del mensaje ${message.sequence}`}
      accessibilityHint="Abrir opciones de edición y eliminación"
      accessibilityState={{
        disabled:
          conversation.sending || Boolean(conversation.editing || conversation.deleting),
      }}
      disabled={
        conversation.sending || Boolean(conversation.editing || conversation.deleting)
      }
      onPress={() => conversation.openMessageActions(message)}
      style={styles.trigger}>
      <Text style={styles.dots}>⋯</Text>
    </Pressable>
  );
}

function MessageOptions({ conversation }: { conversation: Conversation }) {
  const message = conversation.messages.find(
    item => item.id === conversation.actionMessageId,
  );
  if (!message) return null;
  return (
    <Modal
      transparent
      animationType="fade"
      visible
      onRequestClose={conversation.closeMessageActions}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal style={styles.panel}>
          <Text accessibilityRole="header" style={styles.heading}>
            Acciones del mensaje
          </Text>
          {message.own && conversation.canEdit && (
            <ServerButton
              title="Editar mensaje"
              onPress={() => conversation.startEdit(message)}
            />
          )}
          {(message.own || conversation.canManageMessages) && conversation.canDelete && (
            <ServerButton
              title="Eliminar mensaje"
              onPress={() => conversation.startDelete(message)}
            />
          )}
          <ServerButton title="Cancelar" onPress={conversation.closeMessageActions} />
        </View>
      </View>
    </Modal>
  );
}

/** Native modal/back handling presents the shared confirmation and never dismisses a pending delete. */
export function MessageDialogs({ conversation }: { conversation: Conversation }) {
  const selected = conversation.deleting;
  if (!selected) return <MessageOptions conversation={conversation} />;
  return (
    <Modal
      transparent
      animationType="fade"
      visible
      onRequestClose={conversation.cancelDelete}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal style={styles.panel}>
          <Text accessibilityRole="header" style={styles.heading}>
            ¿Eliminar este mensaje?
          </Text>
          <Text style={styles.copy}>
            Se eliminará para todos y no se podrá recuperar.
          </Text>
          {Boolean(selected.error) && (
            <Text accessibilityRole="alert" style={styles.error}>
              {selected.error}
            </Text>
          )}
          <ServerButton
            title="Cancelar"
            disabled={selected.pending}
            onPress={conversation.cancelDelete}
          />
          <ServerButton
            title={selected.pending ? 'Eliminando…' : 'Eliminar'}
            disabled={!conversation.canConfirmDelete}
            onPress={() => void conversation.confirmDelete()}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  trigger: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    marginLeft: 4,
  },
  dots: { fontSize: 26, color: '#E9E7F1' },
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  panel: { backgroundColor: '#202032', borderRadius: 16, padding: 24, gap: 12 },
  heading: { color: theme.colors.text, fontSize: 20, fontWeight: '700' },
  copy: { color: '#C8C8D8', fontSize: 16 },
  error: { color: '#FFB1B9', fontSize: 16 },
});
