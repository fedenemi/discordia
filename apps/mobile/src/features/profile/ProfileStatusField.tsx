import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { profileStatusLength, type useProfileEditor } from '@discordia/shared';
import { Text, View } from 'react-native';
import { profileStyles as styles } from './styles';

/** Shared validation counts Unicode code points, including full emoji. */
export function ProfileStatusField({
  editor,
}: {
  editor: ReturnType<typeof useProfileEditor>;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>Estado personalizado</Text>
      <TextInput
        accessibilityLabel="Estado personalizado"
        editable={!editor.busy}
        value={editor.values.customStatus ?? ''}
        style={styles.input}
        onChangeText={value => editor.setField('customStatus', value)}
      />
      <Text style={styles.hint}>
        {profileStatusLength(editor.values.customStatus ?? '')}/64 · Dejalo vacío para
        quitarlo.
      </Text>
      {editor.errors.customStatus ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {editor.errors.customStatus}
        </Text>
      ) : null}
    </View>
  );
}
