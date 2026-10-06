import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useChannelMessages } from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';

type Props = { conversation: ReturnType<typeof useChannelMessages> };

export function MessageEditor({ conversation }: Props) {
  const edit = conversation.editing!;
  return (
    <View style={editorStyles.editor}>
      <Text style={styles.messageAuthor}>Editar mensaje</Text>
      <TextInput
        accessibilityLabel="Editar mensaje"
        autoFocus
        multiline
        editable={!edit.saving}
        value={edit.draft}
        onChangeText={conversation.setEditDraft}
        style={[styles.input, editorStyles.input]}
      />
      {Boolean(edit.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {edit.error}
        </Text>
      )}
      <View style={editorStyles.actions}>
        <ServerButton
          title={edit.saving ? 'Guardando…' : 'Guardar'}
          disabled={!conversation.canSaveEdit}
          onPress={() => void conversation.saveEdit()}
        />
        <ServerButton
          title="Cancelar"
          disabled={edit.saving}
          onPress={conversation.cancelEdit}
        />
      </View>
    </View>
  );
}

const editorStyles = StyleSheet.create({
  editor: { gap: 8 },
  input: { minHeight: 80, maxHeight: 160, textAlignVertical: 'top' },
  actions: { gap: 8, alignItems: 'stretch' },
});
