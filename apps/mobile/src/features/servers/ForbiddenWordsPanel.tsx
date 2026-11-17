import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { useState, useSyncExternalStore } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  getActiveSession,
  subscribeToSession,
  useActionToastResult,
  useForbiddenWords,
  type ServersAdapter,
} from '@discordia/shared';
import { useVoicePresenceVisibility } from './useVoicePresenceVisibility';
import { ServerButton } from './ServerControls';
import { admin } from './AdministrationUI';
import { styles } from './styles';
import { theme } from '../../components/ui/theme';
const login = () => {
  const session = getActiveSession();
  return `${session?.identity.userId}/${session?.identity.sessionId}`;
};
type Props = {
  serverId: string;
  adapter: ServersAdapter;
  allowed: boolean;
  active: boolean;
};
export function ForbiddenWordsPanel(props: Props) {
  const identity = useSyncExternalStore(subscribeToSession, login, login);
  return <Editor key={`${props.serverId}/${identity}/${props.allowed}`} {...props} />;
}
function Editor({ serverId, adapter, allowed, active }: Props) {
  const visible = useVoicePresenceVisibility(active);
  const form = useForbiddenWords(serverId, adapter, allowed, active && visible);
  const [word, setWord] = useState('');
  useActionToastResult(form.acknowledged, 'Palabras prohibidas guardadas.');
  if (!allowed) return null;
  const disabled = !form.available || !form.baseline || form.loading || form.pending;
  const add = () => {
    if (form.addWord(word)) setWord('');
  };
  return (
    <View style={panel.card} accessibilityLabel="Palabras prohibidas">
      <Text accessibilityRole="header" style={styles.subtitle}>
        Palabras prohibidas
      </Text>
      <Text style={styles.text}>
        Los mensajes que contengan estas palabras se rechazan. Los cambios se aplican al
        guardar.
      </Text>
      {form.loading && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Cargando lista…
        </Text>
      )}
      {!!form.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error}
        </Text>
      )}
      {form.available && !form.baseline && !form.loading && (
        <ServerButton title="Reintentar lectura" onPress={() => void form.refresh()} />
      )}
      {form.baseline && (
        <>
          <Text style={styles.fieldLabel}>Agregar una palabra</Text>
          <TextInput
            accessibilityLabel="Agregar una palabra"
            value={word}
            onChangeText={setWord}
            editable={!disabled}
            style={styles.input}
            returnKeyType="done"
            onSubmitEditing={add}
          />
          {!!form.inputError && (
            <Text accessibilityRole="alert" style={styles.error}>
              {form.inputError}
            </Text>
          )}
          <ServerButton title="Agregar" disabled={disabled} onPress={add} />
          <Text accessibilityLiveRegion="polite" style={admin.muted}>
            {form.draft.length} / 500 palabras{form.dirty ? ' · Cambios sin guardar' : ''}
          </Text>
          {form.draft.length === 0 ? (
            <Text style={styles.text}>
              La lista está vacía
              {form.dirty
                ? '. Guardá para desactivar el filtro.'
                : '; el filtro está desactivado.'}
            </Text>
          ) : (
            <ScrollView nestedScrollEnabled style={panel.list}>
              {form.draft.map(item => (
                <View style={panel.row} key={item}>
                  <Text style={panel.word}>{item}</Text>
                  <ServerButton
                    title="Quitar"
                    accessibilityLabel={`Quitar ${item}`}
                    disabled={disabled}
                    onPress={() => form.removeWord(item)}
                  />
                </View>
              ))}
            </ScrollView>
          )}
          {form.requiresReview && (
            <View style={panel.recovery}>
              <Text accessibilityRole="header" style={styles.fieldLabel}>
                Revisá los cambios
              </Text>
              <Text style={styles.text}>
                {form.uncertain
                  ? 'No pudimos confirmar el guardado.'
                  : 'La lista cambió en otra sesión.'}{' '}
                Compará tu borrador con la lista vigente antes de continuar.
              </Text>
              {form.current ? (
                <>
                  <Text style={styles.fieldLabel}>Tu borrador</Text>
                  <Words words={form.draft} />
                  <Text style={styles.fieldLabel}>Lista vigente</Text>
                  <Words words={form.current.words} />
                  <Text style={styles.text}>
                    Guardar tu lista reemplazará la lista vigente.
                  </Text>
                  <ServerButton
                    title="Usar lista vigente"
                    disabled={form.loading || form.pending}
                    onPress={form.useCurrent}
                  />
                  <ServerButton
                    title="Guardar mi lista sobre la vigente"
                    disabled={form.loading || form.pending}
                    onPress={() => void form.saveDraftOverCurrent()}
                  />
                </>
              ) : (
                <ServerButton
                  title="Consultar lista vigente"
                  disabled={form.loading || form.pending}
                  onPress={() => void form.refresh()}
                />
              )}
            </View>
          )}
          {Boolean(form.error) && (
            <ServerButton
              title="Reintentar lista"
              disabled={form.loading || form.pending}
              onPress={() => void form.refresh()}
            />
          )}
          <ServerButton
            title={form.pending ? 'Guardando…' : 'Guardar cambios'}
            primary
            disabled={form.saveDisabled}
            onPress={() => void form.save()}
          />
        </>
      )}
    </View>
  );
}
function Words({ words }: { words: readonly string[] }) {
  return (
    <ScrollView nestedScrollEnabled style={panel.comparison}>
      <Text style={styles.text}>{words.length ? words.join('\n') : 'Lista vacía'}</Text>
    </ScrollView>
  );
}
const panel = StyleSheet.create({
  card: {
    gap: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 16,
    backgroundColor: theme.colors.surface,
  },
  list: { maxHeight: 320 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  word: { color: theme.colors.text, flex: 1, flexWrap: 'wrap' },
  recovery: {
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
  },
  comparison: { maxHeight: 180 },
});
