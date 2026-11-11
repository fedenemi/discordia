import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  usePrivateCallOwner,
  usePrivateCallState,
  usePrivateCallPresentation,
  type PrivateCallSession,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';

export function MobileCallPanel({ names }: { names: ProfileSummariesReader }) {
  const owner = usePrivateCallOwner();
  return owner ? <ActiveCallPanel owner={owner} names={names} /> : null;
}
function ActiveCallPanel({
  owner,
  names,
}: {
  owner: PrivateCallSession;
  names: ProfileSummariesReader;
}) {
  const { state, name, label } = usePrivateCallPresentation(owner, names);
  const insets = useSafeAreaInsets();
  if (!state.call && !state.error && !state.pending) return null;
  const content = (
    <View
      accessibilityLabel="Llamada privada"
      style={[s.panel, { paddingBottom: Math.max(12, insets.bottom) }]}>
      {state.call && (
        <>
          <Text accessibilityRole="header" style={s.title}>
            {name}
          </Text>
          <Text
            accessibilityLiveRegion={state.incoming ? 'assertive' : 'polite'}
            style={s.text}>
            {label}
          </Text>
        </>
      )}
      {state.error && (
        <Text accessibilityRole="alert" style={s.text}>
          {state.error}
        </Text>
      )}
      <CallActions owner={owner} />
      {state.pending && !state.call && (
        <Text accessibilityLiveRegion="polite" style={s.text}>
          Iniciando llamada…
        </Text>
      )}
      {state.selected && (
        <Text style={s.text}>La llamada termina al salir de la app.</Text>
      )}
    </View>
  );
  return (
    <CallSurface incoming={state.incoming} reject={owner.reject}>
      {content}
    </CallSurface>
  );
}

/** Native modality keeps ringing reachable above existing profile/edit sheets;
 * an ordinary footer leaves navigation available after the call is accepted.
 */
function CallSurface({
  incoming,
  reject,
  children,
}: import('react').PropsWithChildren<{ incoming: boolean; reject: () => void }>) {
  return incoming ? (
    <Modal transparent visible onRequestClose={reject}>
      <View style={s.backdrop}>
        <ScrollView
          style={s.notice}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexGrow: 1 }}
          accessibilityViewIsModal>
          {children}
        </ScrollView>
      </View>
    </Modal>
  ) : (
    <ScrollView style={s.footer} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

function CallActions({ owner }: { owner: PrivateCallSession }) {
  const state = usePrivateCallState(owner);
  const endTitle =
    state.call?.state === 'ringing' ? 'Cancelar llamada' : 'Colgar llamada';
  return (
    <View style={s.actions}>
      {state.pending && !state.call && (
        <ServerButton title="Cancelar llamada" onPress={owner.end} />
      )}
      {state.incoming && (
        <>
          <ServerButton
            primary
            title="Aceptar llamada"
            disabled={state.pending}
            onPress={owner.accept}
          />
          <ServerButton
            destructive
            title="Rechazar llamada"
            disabled={state.pending}
            onPress={owner.reject}
          />
        </>
      )}
      {state.selected && (
        <>
          {state.call?.state === 'active' && (
            <ServerButton
              title={state.muted ? 'Activar micrófono' : 'Silenciar micrófono'}
              selected={state.muted}
              onPress={owner.mute}
            />
          )}
          <ServerButton title={endTitle} onPress={owner.end} />
        </>
      )}
      {(state.call?.state === 'ended' || (!state.call && state.error)) && (
        <ServerButton title="Cerrar llamada" onPress={owner.dismiss} />
      )}
      {state.error && (
        <ServerButton
          title="Consultar llamada"
          disabled={state.connection !== 'ready'}
          onPress={owner.sync}
        />
      )}
    </View>
  );
}
export function PrivateCallButton({
  conversationId,
  name,
}: {
  conversationId?: string;
  name: string;
}) {
  const owner = usePrivateCallOwner();
  return owner ? (
    <CallButton owner={owner} conversationId={conversationId} name={name} />
  ) : null;
}
function CallButton({
  owner,
  conversationId,
  name,
}: {
  owner: PrivateCallSession;
  conversationId?: string;
  name: string;
}) {
  usePrivateCallState(owner);
  return (
    <ServerButton
      title="Llamar"
      accessibilityLabel={`Llamar a ${name}`}
      disabled={!conversationId || !owner.canStart()}
      onPress={() => {
        if (conversationId) owner.start(conversationId);
      }}
    />
  );
}
const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
    backgroundColor: '#080712A8',
  },
  notice: { flexGrow: 0, maxHeight: '80%' },
  footer: { flexGrow: 0, maxHeight: '50%' },
  panel: {
    backgroundColor: '#242234',
    padding: 12,
    gap: 8,
    borderTopWidth: 1,
    borderColor: '#7773b7',
  },
  title: { color: '#f4f2ff', fontSize: 18, fontWeight: '700' },
  text: { color: '#f4f2ff', fontSize: 14 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
