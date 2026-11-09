import { MotionView } from '../../components/ui/MotionView';
import { Avatar } from '../../components/ui/Avatar';
import { Icon, IconButton } from '../../components/ui/Icon';
import { ChannelHeader } from '../../components/ui/ChannelHeader';
import { Sheet } from '../../components/ui/Sheet';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { voiceStyles as call } from './voice.styles';
import { mobileVoicePresenceAdapter } from '../../core/mobileVoicePresenceAdapter';
import { useVoicePresenceVisibility } from '../servers/useVoicePresenceVisibility';
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState, ScrollView, Text, View } from 'react-native';
import {
  getActiveSession,
  useAuthSession,
  useVoicePresence,
  type NamedVoiceParticipant,
  voiceMicrophoneFeedback,
  voiceParticipantMicrophoneLabel,
} from '@discordia/shared';
import { loadMobileConfig } from '../../core/config';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';
import { MobileVoiceRoom, type MobileVoiceSnapshot } from './mobileVoiceRoom';
import { NativeVoiceVideo } from './NativeVoiceVideo';

const initial: MobileVoiceSnapshot = {
  status: 'idle',
  locallyMutedParticipants: new Set(),
  speakingParticipants: new Set(),
  participants: [],
  connectedPeers: 0,
  microphone: { muted: false, trackAvailable: false, announcement: 'idle' },
  video: {
    camera: { status: 'off', pending: false },
    screen: { status: 'off', pending: false },
    remoteCameraUrls: new Map(),
    remoteScreenUrls: new Map(),
  },
};
const labels = {
  idle: 'Voz',
  microphone: 'Micrófono…',
  connecting: 'Conectando…',
  joined: 'Conectado',
  left: 'Desconectado',
  error: 'Sin conexión',
};

/** A route may stay mounted while covered; native audio follows visibility. */
function useVoiceVisibility(close: (message?: string, backgroundOnly?: boolean) => void) {
  const visible = useRef(false);
  const focused = useRef(false);
  // Expo routes can remain mounted when covered. Focus, not just unmount, owns audio.
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      visible.current = AppState.currentState === 'active';
      return () => {
        focused.current = false;
        visible.current = false;
        close();
      };
    }, [close]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      visible.current = focused.current && state === 'active';
      if (!visible.current)
        close('La app pasó a segundo plano. Volvé a unirte para hablar.', true);
    });
    return () => {
      subscription.remove();
      close();
    };
  }, [close]);

  return visible;
}

/** Replace the whole attempt on retry so old native completions cannot update it. */
function useVoiceAttempt(serverId: string, channelId: string) {
  const [snapshot, setSnapshot] = useState(initial);
  const room = useRef<MobileVoiceRoom | undefined>(undefined);
  const muted = useRef(false);

  const close = useCallback((message?: string, backgroundOnly = false) => {
    if (
      backgroundOnly &&
      (room.current?.isNativeVisible() || room.current?.keepsScreenCallAlive())
    )
      return;
    room.current?.close(message);
    room.current = undefined;
  }, []);

  const visible = useVoiceVisibility(close);

  function join() {
    const initialMuted = muted.current;
    if (!visible.current) return;
    close();
    const attempt = new MobileVoiceRoom({
      initialMuted,
      apiBaseUrl: loadMobileConfig().apiBaseUrl,
      serverId,
      channelId,
      refreshSession: mobileGatewaySession.refresh,
      onChange: next => {
        if (room.current === attempt) {
          muted.current = next.microphone.muted;
          setSnapshot(next);
        }
      },
    });
    room.current = attempt;
    void attempt.join();
  }

  function leave() {
    room.current?.leave();
    room.current = undefined;
  }

  return {
    snapshot,
    join,
    close,
    leave,
    setMuted: (value: boolean) => room.current?.setMuted(value),
    setParticipantMuted: (id: string, muted: boolean) =>
      room.current?.setParticipantMuted(id, muted),
    setCamera: (enabled: boolean) => room.current?.setCamera(enabled),
    setScreen: (enabled: boolean) => room.current?.setScreen(enabled),
  };
}

type VoiceChannelProps = {
  banner?: ReactNode;
  serverId: string;
  channelId: string;
  channelName: string;
  channelTopic?: string;
  back: () => void;
  entryDisabled?: boolean;
};

export function VoiceChannel(props: VoiceChannelProps) {
  const { serverId, channelId, channelName, back } = props;
  const controls = useVoiceAttempt(serverId, channelId);
  const { snapshot, join, close } = controls;
  const visible = useVoicePresenceVisibility(Boolean(mobileVoicePresenceAdapter));
  const presence = useVoicePresence(
    serverId,
    [channelId],
    mobileVoicePresenceAdapter,
    mobileGatewaySession.refresh,
    visible,
  );
  const preview = presence.channels[channelId]?.participants ?? [];
  const busy = snapshot.status === 'microphone' || snapshot.status === 'connecting';
  const joined = snapshot.status === 'joined';
  return (
    <View style={call.screen}>
      {props.banner}
      <ChannelHeader
        name={channelName}
        topic={props.channelTopic}
        voice
        status={labels[snapshot.status]}
        connected={joined}
        back={() => {
          close();
          back();
        }}
      />
      <ScrollView contentContainerStyle={call.stage}>
        {snapshot.error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {snapshot.error}
          </Text>
        )}
        {snapshot.video.error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {snapshot.video.error}
          </Text>
        )}
        {snapshot.video.screenError && (
          <Text accessibilityRole="alert" style={styles.error}>
            {snapshot.video.screenError}
          </Text>
        )}
        {joined || preview.length ? (
          <VoiceParticipants
            snapshot={snapshot}
            preview={preview}
            setParticipantMuted={controls.setParticipantMuted}
          />
        ) : (
          <VoiceWelcome channelName={channelName} />
        )}
        {!joined && (
          <ServerButton
            primary
            disabled={busy || props.entryDisabled}
            title={busy ? 'Conectando…' : 'Unirme a voz'}
            onPress={join}
          />
        )}
        {snapshot.microphone.canSpeak === false && (
          <Text accessibilityRole="text">Solo escucha: tu rol no permite hablar.</Text>
        )}
        {snapshot.microphone.announcement === 'error' && (
          <View style={call.feedback}>
            <Text accessibilityRole="alert" style={styles.error}>
              {voiceMicrophoneFeedback(snapshot.microphone)}
            </Text>
            <ServerButton
              title="Reintentar aviso"
              onPress={() => controls.setMuted(snapshot.microphone.muted)}
            />
          </View>
        )}
      </ScrollView>
      <View style={call.footer}>
        {(busy || joined) && <CallControls controls={controls} busy={busy} />}
        <Text style={call.hint}>
          Al compartir, podés mostrar otras apps con audio; la cámara se apaga. Salir de
          esta pantalla o bloquear el teléfono termina la llamada.
        </Text>
      </View>
    </View>
  );
}

function VoiceWelcome({ channelName }: { channelName: string }) {
  return (
    <View style={call.welcome}>
      <View style={call.orbit}>
        <View style={call.portrait}>
          <Icon name="headphones" size={42} color="#B5B9FF" />
        </View>
      </View>
      <Text accessibilityRole="header" style={call.welcomeTitle}>
        {channelName}
      </Text>
      <Text style={call.copy}>Un lugar para hablar con tu comunidad.</Text>
    </View>
  );
}

const cameraLabels = {
  off: 'Activar cámara',
  starting: 'Cancelar cámara',
  on: 'Apagar cámara',
  error: 'Activar cámara',
};

function CallControls({
  controls,
  busy,
}: {
  controls: ReturnType<typeof useVoiceAttempt>;
  busy: boolean;
}) {
  const { snapshot, setMuted, leave, setCamera, setScreen } = controls;
  const screenActive = ['on', 'starting'].includes(snapshot.video.screen.status);
  const cameraActive =
    snapshot.video.camera.status === 'on' || snapshot.video.camera.status === 'starting';
  return (
    <View style={call.controls}>
      {!busy && (
        <View style={[call.control, snapshot.microphone.muted && call.muted]}>
          <IconButton
            icon="microphone"
            muted={snapshot.microphone.muted}
            selected={snapshot.microphone.muted}
            label={
              snapshot.microphone.muted ? 'Reactivar micrófono' : 'Silenciar micrófono'
            }
            disabled={
              snapshot.microphone.canSpeak === false ||
              (snapshot.microphone.announcement === 'pending' &&
                snapshot.microphone.muted)
            }
            onPress={() => setMuted(!snapshot.microphone.muted)}
          />
        </View>
      )}
      {!busy && (
        <ServerButton
          title={cameraLabels[snapshot.video.camera.status]}
          selected={cameraActive}
          disabled={snapshot.video.camera.pending && !cameraActive}
          onPress={() => setCamera(!cameraActive)}
        />
      )}
      {!busy && (
        <ServerButton
          title={
            snapshot.video.screen.status === 'starting'
              ? 'Cancelar pantalla'
              : screenActive
                ? 'Detener pantalla'
                : 'Compartir pantalla'
          }
          selected={screenActive}
          disabled={snapshot.video.screen.pending && !screenActive}
          onPress={() => setScreen(!screenActive)}
        />
      )}
      <View style={call.hangup}>
        <IconButton
          icon="hangup"
          label={busy ? 'Cancelar unión' : 'Salir de voz'}
          onPress={leave}
        />
      </View>
    </View>
  );
}

function VoiceParticipants({
  snapshot,
  preview,
  setParticipantMuted,
}: {
  snapshot: MobileVoiceSnapshot;
  preview: readonly NamedVoiceParticipant[];
  setParticipantMuted: (id: string, muted: boolean) => void;
}) {
  const { user } = useAuthSession();
  const [selected, select] = useState<string>();
  const joined = snapshot.status === 'joined';
  const participants = joined ? snapshot.participants : preview;
  const name = (id: string, index: number) =>
    id === getActiveSession()?.identity.userId
      ? (user?.displayName ?? 'Tu cuenta')
      : (preview.find(item => item.user_id === id)?.displayName ??
        `Participante ${index + 1}`);
  const target = participants.find(item => item.participant_id === selected);
  return (
    <>
      <View style={call.grid} accessibilityLabel="Participantes de voz">
        {participants.map((participant, index) => {
          const label = name(participant.user_id, index);
          const muted = snapshot.locallyMutedParticipants.has(participant.participant_id);
          const own = participant.participant_id === snapshot.participantId;
          const videoUrl = own
            ? snapshot.video.localCameraUrl
            : snapshot.video.remoteCameraUrls.get(participant.participant_id);
          const screenUrl = own
            ? snapshot.video.localScreenUrl
            : snapshot.video.remoteScreenUrls.get(participant.participant_id);
          const speaking =
            joined &&
            !muted &&
            !participant.muted &&
            participant.can_speak !== false &&
            snapshot.speakingParticipants.has(participant.participant_id);
          return (
            <Fragment key={participant.participant_id}>
              <MotionView
                accessibilityLabel={`${label}${speaking ? ', Hablando' : ''}`}
                style={[call.tile, speaking && call.speaking]}>
                {videoUrl ? (
                  <NativeVoiceVideo url={videoUrl} own={own} label={label} />
                ) : (
                  <Avatar size={56} />
                )}
                {/* Reserve the status line so tiles do not jump between words. */}
                <Text
                  style={call.activity}
                  importantForAccessibility={speaking ? 'auto' : 'no'}>
                  {speaking ? 'Hablando' : ' '}
                </Text>
                <View style={call.tileFooter}>
                  <Text
                    numberOfLines={1}
                    accessibilityLabel={`${label}${speaking ? ', Hablando' : ''}`}
                    style={call.name}>
                    {label}
                  </Text>
                  {(muted || participant.muted) && (
                    <View
                      accessibilityLabel={
                        muted
                          ? 'Silenciado para vos'
                          : voiceParticipantMicrophoneLabel(participant)
                      }>
                      <Icon name={muted ? 'headphones' : 'microphone'} muted size={16} />
                    </View>
                  )}
                </View>
                {joined && !own && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Audio de ${label}`}
                    style={call.overflow}
                    onPress={() => select(participant.participant_id)}>
                    <Icon name="more" />
                  </Pressable>
                )}
              </MotionView>
              {screenUrl && (
                <View style={call.screenTile}>
                  <NativeVoiceVideo
                    url={screenUrl}
                    own={own}
                    label={label}
                    kind="screen"
                  />
                  <Text style={call.name}>
                    {own ? 'Tu pantalla' : `Pantalla de ${label}`}
                  </Text>
                </View>
              )}
            </Fragment>
          );
        })}
      </View>
      {target && (
        <Sheet
          title={name(
            target.user_id,
            participants.findIndex(item => item.participant_id === target.participant_id),
          )}
          close={() => select(undefined)}>
          <ServerButton
            title={
              snapshot.locallyMutedParticipants.has(target.participant_id)
                ? 'Volver a oír'
                : 'Silenciar para mí'
            }
            selected={snapshot.locallyMutedParticipants.has(target.participant_id)}
            onPress={() =>
              setParticipantMuted(
                target.participant_id,
                !snapshot.locallyMutedParticipants.has(target.participant_id),
              )
            }
          />
          <Text style={call.hint}>Solo cambia el audio en tu dispositivo.</Text>
        </Sheet>
      )}
    </>
  );
}
