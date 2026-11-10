import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { StyleSheet, Text, View } from 'react-native';
import { useChannelMessages } from '@discordia/shared';
import { IconButton } from '../../components/ui/Icon';
import { styles } from '../servers/styles';

type Props = { conversation: ReturnType<typeof useChannelMessages> };

export function MessageEditor({ conversation }: Props) {
  const edit = conversation.editing!;
  return (
    <View style={editorStyles.editor}>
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
        <IconButton
          icon="check"
          label={edit.saving ? 'Guardando…' : 'Guardar mensaje'}
          disabled={!conversation.canSaveEdit}
          onPress={() => void conversation.saveEdit()}
        />
        <IconButton
          icon="close"
          label="Cancelar edición"
          disabled={edit.saving}
          onPress={conversation.cancelEdit}
        />
      </View>
    </View>
  );
}

const editorStyles = StyleSheet.create({
  editor: { gap: 8 },
  input: {
    minHeight: 48,
    maxHeight: 160,
    textAlignVertical: 'top',
    borderWidth: 0,
    backgroundColor: 'transparent',
    padding: 0,
  },
  actions: { flexDirection: 'row', gap: 4, justifyContent: 'flex-end' },
});
