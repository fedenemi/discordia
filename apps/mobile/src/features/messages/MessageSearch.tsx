import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  findNodeHandle,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useMessageSearchMembers,
  useMessageSearchResultNames,
  useServerMessageSearch,
  type MemberRolesAdapter,
  type MessageSearchReader,
  type ProfileNamesReader,
  type RefreshSessionHandler,
  type ServerDetail,
} from '@discordia/shared';
import { theme } from '../../components/ui/theme';

export type MessageSearchProps = {
  server: ServerDetail;
  reader: MessageSearchReader;
  membersAdapter: MemberRolesAdapter;
  namesReader: ProfileNamesReader;
  refreshSession?: RefreshSessionHandler;
};

/** The modal leaves its conversation mounted. Backgrounding discards protected
 * results and pending reads; foreground requires a fresh explicit search.
 * Native Back and the close action share focus restoration to the entry.
 */
export function MessageSearchEntry(props: MessageSearchProps) {
  const [open, setOpen] = useState(false);
  const entry = useRef<View>(null);
  const close = useCallback(() => {
    setOpen(false);
    const handle = findNodeHandle(entry.current);
    if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
  }, []);
  return (
    <>
      <Pressable
        ref={entry}
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [s.button, pressed && s.buttonPressed]}>
        <Text style={s.buttonText}>Buscar mensajes</Text>
      </Pressable>
      {open && <SearchModal {...props} close={close} />}
    </>
  );
}

function SearchModal(props: MessageSearchProps & { close: () => void }) {
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const { close } = props;
  useFocusEffect(useCallback(() => close, [close]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      setForeground(state === 'active'),
    );
    return () => subscription.remove();
  }, []);
  return (
    <Modal visible animationType="none" onRequestClose={props.close}>
      <SafeAreaView style={s.screen} accessibilityViewIsModal>
        <View style={s.heading}>
          <Text accessibilityRole="header" style={s.title}>
            Buscar mensajes
          </Text>
          <Button title="Cerrar búsqueda" onPress={props.close} />
        </View>
        {foreground ? (
          <MessageSearchPanel {...props} />
        ) : (
          <Text style={s.text}>Volvé a la app para buscar de nuevo.</Text>
        )}
      </SafeAreaView>
    </Modal>
  );
}

type SearchModel = ReturnType<typeof useServerMessageSearch>;
type FormProps = MessageSearchProps & { model: SearchModel };

export function MessageSearchPanel(props: MessageSearchProps) {
  const visibility = props.server.channels
    .map(channel => channel.id)
    .sort()
    .join(',');
  const model = useServerMessageSearch(
    props.server.id,
    props.reader,
    visibility,
    props.refreshSession,
  );
  return (
    <KeyboardAvoidingView
      style={s.body}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        <Text style={s.text}>{props.server.name}</Text>
        <SearchForm {...props} model={model} />
        <SearchFeedback model={model} />
        <SearchResults {...props} model={model} />
        <PageActions model={model} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function SearchForm(props: FormProps) {
  const { model } = props;
  return (
    <>
      <Text style={s.text}>Texto</Text>
      <TextInput
        accessibilityLabel="Texto"
        value={model.text}
        onChangeText={model.setText}
        style={s.input}
        returnKeyType="search"
        onSubmitEditing={() => void model.search()}
      />
      <AuthorFilter {...props} />
      {model.authorId !== '' && (
        <Text style={s.muted}>Autor seleccionado: {model.authorId}</Text>
      )}
      {model.authorId !== '' && (
        <Button title="Quitar autor" onPress={() => model.setAuthorId('')} />
      )}
      <Button
        title="Buscar"
        primary
        disabled={
          model.loading ||
          model.loadingMore ||
          (!model.text.trim() && !model.authorId.trim())
        }
        onPress={() => void model.search()}
      />
    </>
  );
}

function AuthorFilter(props: FormProps) {
  const { model } = props;
  const [uuidMode, setUuidMode] = useState(false);
  return (
    <>
      <Button
        title={uuidMode ? 'Elegir miembro por nombre' : 'Ingresar UUID de autor'}
        onPress={() => {
          setUuidMode(!uuidMode);
          model.setAuthorId('');
        }}
      />
      {uuidMode ? (
        <>
          <Text style={s.text}>UUID del autor</Text>
          <TextInput
            accessibilityLabel="UUID del autor"
            value={model.authorId}
            onChangeText={model.setAuthorId}
            style={s.input}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </>
      ) : (
        <MemberPicker
          serverId={props.server.id}
          adapter={props.membersAdapter}
          reader={props.namesReader}
          value={model.authorId}
          select={model.setAuthorId}
        />
      )}
    </>
  );
}

function SearchResults(props: FormProps) {
  const { model } = props;
  const names = useMessageSearchResultNames(
    props.server.id,
    model.items,
    props.namesReader,
  );
  return (
    <>
      {model.items.map(item => (
        <View key={item.id} style={s.result}>
          <Text style={s.text}>{names.get(item.authorId) ?? item.authorId}</Text>
          <Text style={s.muted}>
            #
            {props.server.channels.find(channel => channel.id === item.channelId)?.name ??
              item.channelId}{' '}
            · {new Date(item.createdAt).toLocaleString('es-AR')}
            {item.editedAt ? ' · editado' : ''}
          </Text>
          <Text selectable style={s.text}>
            {item.content}
          </Text>
          <Button
            title={`Filtrar por autor ${names.get(item.authorId) ?? item.authorId}`}
            onPress={() => model.setAuthorId(item.authorId)}
          />
        </View>
      ))}
    </>
  );
}

function PageActions({ model }: { model: SearchModel }) {
  return (
    <>
      {model.cursor && !model.error && (
        <Button
          title="Cargar más"
          disabled={model.loadingMore}
          onPress={() => void model.loadMore()}
        />
      )}
      {model.loaded && (
        <Button
          title="Actualizar resultados"
          disabled={model.loading || model.loadingMore}
          onPress={() => void model.search()}
        />
      )}
    </>
  );
}

function SearchFeedback({ model }: { model: ReturnType<typeof useServerMessageSearch> }) {
  const status = model.loading
    ? 'Buscando…'
    : model.loadingMore
      ? 'Cargando más resultados…'
      : model.loaded && !model.items.length
        ? 'No hay mensajes que coincidan.'
        : !model.loaded && !model.error
          ? 'Ingresá texto o elegí un autor para buscar.'
          : '';
  return (
    <>
      <Text accessibilityLiveRegion="polite" style={s.muted}>
        {status}
      </Text>
      {model.error && (
        <View>
          <Text accessibilityRole="alert" style={s.text}>
            {model.error.message}
          </Text>
          {model.error.code === 'unavailable' && (
            <Button title="Reintentar búsqueda" onPress={() => void model.retry()} />
          )}
          {model.error.code === 'session_expired' && model.canRecover && (
            <Button
              title="Recuperar sesión"
              disabled={model.recovering}
              onPress={() => void model.recover()}
            />
          )}
        </View>
      )}
    </>
  );
}

type PickerProps = {
  serverId: string;
  adapter: MemberRolesAdapter;
  reader: ProfileNamesReader;
  value: string;
  select: (id: string) => void;
};
function MemberPicker({ serverId, adapter, reader, value, select }: PickerProps) {
  const { roster, options } = useMessageSearchMembers(serverId, adapter, reader);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const selected = options.find(option => option.id === value);
  const matches = options.filter(option =>
    option.label.toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es')),
  );
  if (roster.error?.code === 'forbidden')
    return (
      <Text style={s.muted}>
        El listado de miembros requiere permisos de gestión. Podés ingresar el UUID o
        elegir un autor de los resultados.
      </Text>
    );
  return (
    <View style={s.content}>
      <Text style={s.text}>Autor{selected ? `: ${selected.label}` : ' (opcional)'}</Text>
      <TextInput
        accessibilityLabel="Buscar en miembros cargados"
        style={s.input}
        value={query}
        onChangeText={value => {
          setQuery(value);
          setExpanded(true);
        }}
      />
      <Button
        title={expanded ? 'Ocultar miembros' : 'Ver miembros cargados'}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded && (
        <MemberChoices
          options={matches}
          value={value}
          select={id => {
            select(id);
            setExpanded(false);
          }}
        />
      )}
      {expanded && roster.loaded && !matches.length && (
        <Text style={s.muted}>Sin coincidencias en los miembros cargados.</Text>
      )}
      <MemberFeedback roster={roster} />
    </View>
  );
}

function MemberChoices({
  options,
  value,
  select,
}: {
  options: readonly { id: string; label: string }[];
  value: string;
  select: (id: string) => void;
}) {
  return (
    <>
      {options.map(option => (
        <Button
          key={option.id}
          title={`${option.label} (${option.id})`}
          selected={option.id === value}
          onPress={() => select(option.id)}
        />
      ))}
    </>
  );
}

function Button({
  title,
  onPress,
  disabled = false,
  selected = false,
  primary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        primary && s.primaryButton,
        selected && s.selected,
        pressed && !disabled && s.buttonPressed,
        disabled && s.buttonDisabled,
      ]}>
      <Text style={s.buttonText}>{title}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  body: { flex: 1 },
  content: { padding: 12, gap: 12 },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    padding: 12,
    gap: 12,
  },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: '700', flexGrow: 1 },
  text: { color: theme.colors.text, fontSize: 16 },
  muted: { color: theme.colors.muted, fontSize: 14 },
  input: {
    color: theme.colors.text,
    backgroundColor: theme.colors.input,
    minHeight: 48,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
    padding: 12,
  },
  button: {
    minHeight: 48,
    padding: 12,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.accentBorder,
    backgroundColor: theme.colors.brandSoft,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonText: {
    color: theme.colors.text,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  primaryButton: {
    backgroundColor: theme.colors.action,
    borderColor: theme.colors.brand,
  },
  buttonPressed: { opacity: 0.75 },
  buttonDisabled: { opacity: 0.45 },
  selected: { borderColor: theme.colors.brand },
  result: {
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
  },
});

function MemberFeedback({
  roster,
}: {
  roster: ReturnType<typeof useMessageSearchMembers>['roster'];
}) {
  return (
    <View>
      {roster.loading && (
        <Text accessibilityLiveRegion="polite" style={s.muted}>
          Cargando miembros…
        </Text>
      )}
      {roster.error && (
        <Text accessibilityRole="alert" style={s.text}>
          No pudimos cargar los miembros. Podés ingresar el UUID del autor.
        </Text>
      )}
      {(roster.error || roster.stale) && (
        <Button title="Reintentar miembros" onPress={() => void roster.refresh()} />
      )}
      {roster.hasMore && (
        <Button
          title="Cargar más miembros"
          disabled={roster.loadingMore}
          onPress={() => void roster.loadMore()}
        />
      )}
    </View>
  );
}
