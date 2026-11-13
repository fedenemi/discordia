import { useState, useRef } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  usePrivateCallOwner,
  usePrivateCallState,
  usePrivateCallPresentation,
  type PrivateCallSession,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { CallSpeakerButton } from './CallSpeakerButton';
import { MobilePrivateVideo } from './PrivateVideo';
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
  return (
    <CallPresentation
      key={state.call?.id ?? 'idle'}
      owner={owner}
      presentation={{ state, name, label }}
    />
  );
}
type CallPresentationProps = {
  owner: PrivateCallSession;
  presentation: ReturnType<typeof usePrivateCallPresentation>;
};
function CallPresentation({ owner, presentation }: CallPresentationProps) {
  const { state, name } = presentation;
  const { expanded, setExpanded, focus, setFocus, minimize, sizeRef } = useCallDisplay();
  const active = state.selected && state.call?.state === 'active';
  const insets = useSafeAreaInsets();
  if (!state.call && !state.error && !state.pending) return null;
  const content = (
    <View
      accessibilityLabel="Llamada privada"
      style={[s.panel, { paddingBottom: Math.max(12, insets.bottom) }]}>
      <CallHeading presentation={presentation} />
      {active && (
        <ServerButton
          focusRef={sizeRef}
          title={expanded ? 'Minimizar' : 'Ampliar llamada'}
          onPress={expanded ? minimize : () => setExpanded(true)}
        />
      )}
      <CallActions owner={owner} />
      <MobilePrivateVideo
        name={name}
        expanded={expanded && active}
        focus={focus}
        onFocus={id => {
          setFocus(id);
          setExpanded(true);
        }}
      />
      {state.pending && !state.call && (
        <Text accessibilityLiveRegion="polite" style={s.text}>
          Iniciando llamada…
        </Text>
      )}
      <Text style={s.text}>Al salir, sólo continúa si compartís pantalla.</Text>
    </View>
  );
  return (
    <CallSurface
      incoming={state.incoming}
      reject={owner.reject}
      expanded={expanded && active}
      onBack={focus ? () => setFocus(null) : minimize}>
      {content}
    </CallSurface>
  );
}

function CallHeading({ presentation }: Pick<CallPresentationProps, 'presentation'>) {
  const { state, name, label } = presentation;
  return (
    <>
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
    </>
  );
}
/** Native modality keeps ringing reachable above existing profile/edit sheets;
 * an ordinary footer leaves navigation available after the call is accepted.
 */
function CallSurface({
  incoming,
  reject,
  children,
  expanded,
  onBack,
}: import('react').PropsWithChildren<{
  incoming: boolean;
  reject: () => void;
  expanded: boolean;
  onBack: () => void;
}>) {
  const insets = useSafeAreaInsets();
  return expanded ? (
    <Modal visible onRequestClose={onBack}>
      <ScrollView
        style={{ flex: 1, backgroundColor: '#242234' }}
        contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top }}
        accessibilityViewIsModal>
        {children}
      </ScrollView>
    </Modal>
  ) : incoming ? (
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
            <>
              <CallSpeakerButton key={state.call.id} callId={state.call.id} />
              <ServerButton
                title={state.muted ? 'Activar micrófono' : 'Silenciar micrófono'}
                selected={state.muted}
                onPress={owner.mute}
              />
            </>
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

function useCallDisplay() {
  const [expanded, setExpanded] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const sizeRef = useRef<View | null>(null);
  const minimize = () => {
    setFocus(null);
    setExpanded(false);
    setTimeout(() => {
      if (sizeRef.current) {
        const tag = findNodeHandle(sizeRef.current);
        if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
      }
    }, 0);
  };
  return { expanded, setExpanded, focus, setFocus, minimize, sizeRef };
}
