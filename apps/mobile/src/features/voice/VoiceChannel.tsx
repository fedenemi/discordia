import { MotionView } from '../../components/ui/MotionView';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState, ScrollView, Text, View } from 'react-native';
import {
  getActiveSession,
  voiceMicrophoneFeedback,
  voiceParticipantMicrophoneLabel,
} from '@discordia/shared';
import { loadMobileConfig } from '../../core/config';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { ServerButton } from '../servers/ServerControls';
import { styles } from '../servers/styles';
import { MobileVoiceRoom, type MobileVoiceSnapshot } from './mobileVoiceRoom';

const initial: MobileVoiceSnapshot = {
  status: 'idle',
  locallyMutedParticipants: new Set(),
  participants: [],
  connectedPeers: 0,
  microphone: { muted: false, trackAvailable: false, announcement: 'idle' },
};
const labels = {
  idle: 'Todavía no entraste a la sala.',
  microphone: 'Preparando el micrófono…',
  connecting: 'Esperando autorización de la sala…',
  joined: 'En la sala. El audio se conecta con cada participante.',
  left: 'Saliste de voz. El micrófono y el audio están apagados.',
  error: 'La llamada se interrumpió.',
};

/** A route may stay mounted while covered; native audio follows visibility. */
function useVoiceVisibility(close: (message?: string) => void) {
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
        close('La app pasó a segundo plano. Volvé a unirte para hablar.');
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

  const close = useCallback((message?: string) => {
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

  function setMuted(value: boolean) {
    room.current?.setMuted(value);
  }

  function setParticipantMuted(id: string, muted: boolean) {
    room.current?.setParticipantMuted(id, muted);
  }

  return { snapshot, join, close, leave, setMuted, setParticipantMuted };
}

type VoiceChannelProps = {
  serverId: string;
  channelId: string;
  channelName: string;
  back: () => void;
  entryDisabled?: boolean;
};

function MicrophoneControls({
  snapshot,
  setMuted,
}: {
  snapshot: MobileVoiceSnapshot;
  setMuted: (value: boolean) => void;
}) {
  return (
    <>
      <ServerButton
        primary
        disabled={
          snapshot.microphone.announcement === 'pending' && snapshot.microphone.muted
        }
        title={snapshot.microphone.muted ? 'Reactivar micrófono' : 'Silenciar micrófono'}
        onPress={() => setMuted(!snapshot.microphone.muted)}
      />
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        {voiceMicrophoneFeedback(snapshot.microphone)}
      </Text>
      {snapshot.microphone.announcement === 'error' && (
        <ServerButton
          title="Reintentar aviso"
          onPress={() => setMuted(snapshot.microphone.muted)}
        />
      )}
    </>
  );
}

export function VoiceChannel(props: VoiceChannelProps) {
  const { serverId, channelId, channelName, back } = props;
  const { snapshot, join, close, leave, setMuted, setParticipantMuted } = useVoiceAttempt(
    serverId,
    channelId,
  );
  const busy = snapshot.status === 'microphone' || snapshot.status === 'connecting';
  const joined = snapshot.status === 'joined';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>CANAL DE VOZ</Text>
      <Text accessibilityRole="header" style={styles.title}>
        {channelName}
      </Text>
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        {labels[snapshot.status]}
      </Text>
      {snapshot.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {snapshot.error}
        </Text>
      )}
      {!joined && (
        <ServerButton
          primary
          disabled={busy || props.entryDisabled}
          title={busy ? 'Conectando…' : 'Unirme a voz'}
          onPress={join}
        />
      )}
      {joined && (
        <>
          <MicrophoneControls snapshot={snapshot} setMuted={setMuted} />
          <VoiceParticipants
            snapshot={snapshot}
            setParticipantMuted={setParticipantMuted}
          />
        </>
      )}
      {(busy || joined) && (
        <ServerButton title={busy ? 'Cancelar unión' : 'Salir de voz'} onPress={leave} />
      )}
      <Text style={styles.hint}>
        Salir de esta pantalla o dejar la app en segundo plano corta la llamada.
      </Text>
      <ServerButton
        title="Volver al servidor"
        onPress={() => {
          close();
          back();
        }}
      />
    </ScrollView>
  );
}

function VoiceParticipants({
  snapshot,
  setParticipantMuted,
}: {
  snapshot: MobileVoiceSnapshot;
  setParticipantMuted: (id: string, muted: boolean) => void;
}) {
  const userId = getActiveSession()?.identity.userId;
  return (
    <View style={styles.voiceList}>
      <Text style={styles.subtitle}>Participantes: {snapshot.participants.length}</Text>
      <Text style={styles.hint}>Conexiones de audio: {snapshot.connectedPeers}</Text>
      {snapshot.participants.map((participant, index) => (
        <MotionView key={participant.participant_id} style={styles.voiceParticipant}>
          <View style={styles.voiceAvatar} accessibilityElementsHidden>
            <Text style={styles.subtitle}>{index + 1}</Text>
          </View>
          <Text style={styles.text}>
            {participant.user_id === userId ? 'Tu cuenta' : `Participante ${index + 1}`} —{' '}
            {voiceParticipantMicrophoneLabel(participant)}
          </Text>
          {participant.participant_id !== snapshot.participantId && (
            <ServerButton
              title={`${snapshot.locallyMutedParticipants.has(participant.participant_id) ? 'Volver a oír' : 'Silenciar para mí'} participante ${index + 1}`}
              onPress={() =>
                setParticipantMuted(
                  participant.participant_id,
                  !snapshot.locallyMutedParticipants.has(participant.participant_id),
                )
              }
            />
          )}
        </MotionView>
      ))}
    </View>
  );
}
