import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, ScrollView, Text, View } from 'react-native';
import { router, useGlobalSearchParams, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Sheet } from '../../components/ui/Sheet';
import { ServerButton } from './ServerControls';
import { styles } from './styles';
import {
  useServerDeletion,
  useServerDeletionWorkspace,
  useServerDeletionPresentation,
  useOptionalNotificationSession,
  type ServerDeletionOperation,
  type ServerDeletionRecoveryStore,
  type ServersAdapter,
} from '@discordia/shared';
import { serverDeletionRecoveryStore } from '../../core/serverDeletionRecoveryStore';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';

type WorkspaceProps = {
  children: ReactNode;
  adapter?: ServersAdapter;
  store?: ServerDeletionRecoveryStore;
};

/** Own intents above Expo's stack: replace/push unmounts Home screens, but must
 * not turn acknowledged pending/completed state back into an unknown locator.
 * Route components still own resources; Shared's terminal fence withdraws them.
 */
export function ServerDeletionWorkspace({
  children,
  adapter = mobileServersAdapter,
  store,
}: WorkspaceProps) {
  const path = usePathname();
  const { server, channel, view } = useGlobalSearchParams<{
    server?: string;
    channel?: string;
    view?: string;
  }>();
  const [active, setActive] = useState(AppState.currentState === 'active');
  const notifications = useOptionalNotificationSession();
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next =>
      setActive(next === 'active'),
    );
    return () => subscription.remove();
  }, []);
  const present = path === '/home' && active;
  const navigationKey = [path, server, channel, view, present].join('|');
  const unavailable = (id: string) => {
    notifications?.removeScopes([id]);
    if (present && server === id)
      router.replace({
        pathname: '/home',
        params: { server: undefined, channel: undefined, view: undefined },
      });
  };
  return (
    <ServerDeletionProvider
      selectedServerId={present && view !== 'create' ? server : undefined}
      navigationKey={navigationKey}
      adapter={adapter}
      store={store}
      onTerminal={operation => notifications?.removeScopes([operation.serverId])}
      onUnavailable={unavailable}>
      <View style={styles.safe}>
        <ServerDeletionFeedback visible={present} />
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    </ServerDeletionProvider>
  );
}

type Workspace = ReturnType<typeof useServerDeletionWorkspace> & {
  selectedServerId?: string;
  navigationKey?: string;
  adapter: ServersAdapter;
  store: ServerDeletionRecoveryStore;
  onTerminal: (operation: ServerDeletionOperation) => void;
  onUnavailable?: (id: string) => void;
};
const DeletionContext = createContext<Workspace | null>(null);

/** Keep intents above detail withdrawal. Restoring UUIDs only offers a manual
 * read; it never acknowledges deletion or sends a command. Logical-login keys
 * retire account reads while same-session token renewal preserves live owners.
 */
export function ServerDeletionProvider({
  selectedServerId,
  navigationKey,
  adapter,
  store = serverDeletionRecoveryStore,
  onTerminal,
  onUnavailable,
  children,
}: {
  selectedServerId?: string;
  navigationKey?: string;
  adapter: ServersAdapter;
  store?: ServerDeletionRecoveryStore;
  onTerminal: (operation: ServerDeletionOperation) => void;
  onUnavailable?: (id: string) => void;
  children: ReactNode;
}) {
  const workspace = useServerDeletionWorkspace(store);
  return (
    <DeletionContext
      value={{
        ...workspace,
        selectedServerId,
        navigationKey,
        adapter,
        store,
        onTerminal,
        onUnavailable,
      }}>
      {children}
    </DeletionContext>
  );
}

/** Each server/login keeps one hook as its dialog becomes a recovery card.
 * A route change cancels unfinished consent and late callbacks, but accepted
 * operation identity remains mounted for monotonic manual progress checks.
 */
function useDeletionEntry(id: string, workspace: Workspace) {
  const form = useServerDeletion(
    id,
    workspace.adapter,
    workspace.store,
    workspace.onTerminal,
  );
  const serial = workspace.request?.id === id ? workspace.request.serial : 0;
  const unavailable = useRef(workspace.onUnavailable);
  useEffect(() => {
    unavailable.current = workspace.onUnavailable;
  }, [workspace.onUnavailable]);
  useEffect(() => {
    if (form.error?.code === 'server_unavailable') unavailable.current?.(id);
  }, [form.error, id]);
  return {
    form,
    ...useServerDeletionPresentation(
      form,
      workspace.selectedServerId,
      serial,
      workspace.restored.includes(id),
      workspace.navigationKey,
    ),
  };
}

function deletionStatus(form: ReturnType<typeof useServerDeletion>) {
  if (form.operation?.status === 'completed')
    return 'Servidor eliminado. Limpieza completada.';
  if (form.operation?.status === 'pending')
    return 'Servidor eliminado; limpieza pendiente.';
  return 'Eliminación por comprobar. La referencia guardada no confirma que el servidor se haya eliminado.';
}

const consequence =
  'Esta acción es permanente. Se eliminarán el servidor y todos sus canales, mensajes y roles. Tu cuenta y las otras comunidades se conservan.';

export function ServerDeletionAction({ serverId }: { serverId: string }) {
  const workspace = useContext(DeletionContext);
  if (!workspace?.adapter.deletion || !workspace.adapter.membership) return null;
  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Eliminar servidor
      </Text>
      <Text style={styles.text}>{consequence}</Text>
      <ServerButton
        title="Eliminar servidor"
        destructive
        onPress={() => workspace.requestDeletion(serverId)}
      />
    </View>
  );
}

export function ServerDeletionFeedback({ visible = true }: { visible?: boolean }) {
  const workspace = useContext(DeletionContext);
  const insets = useSafeAreaInsets();
  if (!workspace || (!workspace.ids.length && !workspace.storageError)) return null;
  return (
    <ScrollView
      style={{ flexGrow: 0, maxHeight: '40%', display: visible ? 'flex' : 'none' }}
      contentContainerStyle={{ padding: 12, paddingTop: insets.top + 12 }}
      keyboardShouldPersistTaps="handled">
      {workspace.storageError && (
        <View>
          <Text accessibilityRole="alert" style={styles.error}>
            No pudimos cargar las referencias de eliminación.
          </Text>
          <ServerButton title="Volver a cargar referencias" onPress={workspace.reload} />
        </View>
      )}
      {workspace.ids.map(id => (
        <DeletionEntry
          key={`${workspace.identityKey}|${id}`}
          id={id}
          present={visible}
          workspace={workspace}
        />
      ))}
    </ScrollView>
  );
}

type Entry = ReturnType<typeof useDeletionEntry>;
function DeletionEntry({
  id,
  workspace,
  present,
}: {
  id: string;
  workspace: Workspace;
  present: boolean;
}) {
  const entry = useDeletionEntry(id, workspace);
  const { form } = entry;
  const busy = form.phase === 'submitting' || form.checking;
  return (
    <>
      {present && entry.visible && (
        <Sheet
          title={`¿Eliminar ${form.serverName ?? 'servidor'}?`}
          close={entry.cancel}
          locked={busy}>
          <Text style={styles.text}>{consequence}</Text>
          <DeletionForm form={form} cancel={entry.cancel} />
        </Sheet>
      )}
      {present && entry.feedback && <DeletionCard id={id} entry={entry} />}
    </>
  );
}

function DeletionCard({ id, entry }: { id: string; entry: Entry }) {
  const { form } = entry;
  const busy = form.phase === 'submitting' || form.checking;
  return (
    <View style={styles.form} accessibilityLabel={`Eliminación de ${id}`}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        {form.serverName ?? `Servidor ${id}`}
      </Text>
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        {deletionStatus(form)}
      </Text>
      {form.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error.message}
        </Text>
      )}
      {form.checking && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Comprobando eliminación…
        </Text>
      )}
      {form.operation?.status !== 'completed' && (
        <ServerButton
          title="Comprobar eliminación"
          disabled={busy}
          onPress={() => void form.checkStatus()}
        />
      )}
      <ServerButton title="Ocultar estado" disabled={busy} onPress={entry.dismiss} />
    </View>
  );
}

type Form = ReturnType<typeof useServerDeletion>;
type FormProps = { form: Form; cancel: () => void };
function canConfirm(form: Form) {
  return (
    form.isOwner === true &&
    ['confirming', 'invalid_confirmation', 'submitting'].includes(form.phase)
  );
}
function DeletionForm({ form, cancel }: FormProps) {
  return (
    <View accessibilityLiveRegion="polite">
      {form.phase === 'loading' && (
        <Text style={styles.text}>Comprobando propietario…</Text>
      )}
      {form.phase === 'submitting' && (
        <Text style={styles.text}>Solicitando eliminación…</Text>
      )}
      {form.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error.message}
        </Text>
      )}
      {canConfirm(form) && <ConfirmationNameField form={form} />}
      <DeletionActions form={form} cancel={cancel} />
    </View>
  );
}
function ConfirmationNameField({ form }: Pick<FormProps, 'form'>) {
  return (
    <View>
      <Text style={styles.text}>Escribí el nombre del servidor: {form.serverName}</Text>
      <TextInput
        accessibilityLabel="Nombre del servidor para confirmar eliminación"
        style={styles.input}
        value={form.confirmation}
        autoCorrect={false}
        editable={form.phase !== 'submitting' && !form.checking}
        autoCapitalize="none"
        onChangeText={form.editConfirmation}
      />
    </View>
  );
}
function DeletionActions({ form, cancel }: FormProps) {
  const busy = form.phase === 'submitting' || form.checking;
  return (
    <>
      <ServerButton title="Cancelar" disabled={busy} onPress={cancel} />
      {canConfirm(form) && (
        <ServerButton
          title="Confirmar eliminación"
          destructive
          disabled={busy}
          onPress={() => void form.confirm()}
        />
      )}
      {form.phase === 'loading' && form.error && (
        <ServerButton
          title="Volver a comprobar propietario"
          onPress={() => void form.open()}
        />
      )}
      {form.phase === 'outcome_uncertain' && (
        <ServerButton
          title="Comprobar eliminación"
          disabled={busy}
          onPress={() => void form.checkStatus()}
        />
      )}
    </>
  );
}
