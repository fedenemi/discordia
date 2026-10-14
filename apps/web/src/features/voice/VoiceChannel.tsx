import { useEffect, useRef, useState } from 'react';
import {
  voiceMicrophoneFeedback,
  voiceParticipantMicrophoneLabel,
  type RefreshSessionHandler,
} from '@discordia/shared';
import { loadWebConfig } from '../../core/config';
import { WebVoiceRoom, type VoiceRoomSnapshot } from './voiceRoom';
import './voice.css';

type Props = Readonly<{
  serverId: string;
  channelId: string;
  serverName: string;
  channelName: string;
  refreshSession: RefreshSessionHandler;
  back: () => void;
  entryDisabled?: boolean;
}>;

const initial: VoiceRoomSnapshot = {
  status: 'idle',
  locallyMutedParticipants: new Set(),
  participants: [],
  remoteStreams: new Map(),
  connectedPeers: 0,
  microphone: { muted: false, trackAvailable: false, announcement: 'idle' },
};

function RemoteAudio({ stream }: { stream: MediaStream }) {
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    element.srcObject = stream;
    void element.play().catch(() => undefined);
    return () => {
      element.pause();
      element.srcObject = null;
    };
  }, [stream]);
  return (
    <audio
      ref={audio}
      autoPlay
      controls
      aria-label="Audio de otro participante"
    />
  );
}

/** Only the current attempt may publish UI state; retry owns new media and socket. */
function useVoiceAttempt({ serverId, channelId, refreshSession }: Props) {
  const [state, setState] = useState<VoiceRoomSnapshot>(initial);
  const room = useRef<WebVoiceRoom | null>(null);
  const muted = useRef(false);
  useEffect(
    () => () => {
      room.current?.close();
      room.current = null;
    },
    [],
  );

  function join() {
    const initialMuted = muted.current;
    room.current?.close();
    const attempt = new WebVoiceRoom({
      initialMuted,
      apiBaseUrl: loadWebConfig().apiBaseUrl,
      serverId,
      channelId,
      refreshSession,
      onChange: (next) => {
        if (room.current === attempt) {
          muted.current = next.microphone.muted;
          setState(next);
        }
      },
    });
    room.current = attempt;
    void attempt.join();
  }

  function leave() {
    room.current?.leave();
    room.current = null;
  }

  function setMuted(value: boolean) {
    room.current?.setMuted(value);
  }

  function setParticipantMuted(id: string, muted: boolean) {
    room.current?.setParticipantMuted(id, muted);
  }

  return { state, join, leave, setMuted, setParticipantMuted };
}

const labels = {
  idle: 'Todavía no estás en voz.',
  microphone: 'Esperando permiso para usar el micrófono…',
  connecting: 'Comprobando acceso al canal…',
  joined: 'Estás en el canal de voz.',
  left: 'Saliste de voz. El micrófono y el audio están apagados.',
  error: 'No pudimos conectar la llamada.',
};

function VoiceParticipants({
  state,
  setParticipantMuted,
}: {
  state: VoiceRoomSnapshot;
  setParticipantMuted: (id: string, muted: boolean) => void;
}) {
  return (
    <div>
      <h2>Participantes ({state.participants.length})</h2>
      <ul>
        {state.participants.map((person, index) => (
          <li key={person.participant_id}>
            Participante {index + 1} — {voiceParticipantMicrophoneLabel(person)}
            {person.participant_id !== state.participantId && (
              <button
                type="button"
                aria-label={`${state.locallyMutedParticipants.has(person.participant_id) ? 'Volver a oír' : 'Silenciar para mí'} participante ${index + 1}`}
                aria-pressed={state.locallyMutedParticipants.has(
                  person.participant_id,
                )}
                onClick={() =>
                  setParticipantMuted(
                    person.participant_id,
                    !state.locallyMutedParticipants.has(person.participant_id),
                  )
                }
              >
                {state.locallyMutedParticipants.has(person.participant_id)
                  ? 'Volver a oír'
                  : 'Silenciar para mí'}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p>Conexiones de audio: {state.connectedPeers}</p>
      {state.error && <p role="alert">{state.error}</p>}
      <p>Si el navegador bloquea el audio, usá sus controles.</p>
    </div>
  );
}

function MicrophoneControls({
  state,
  setMuted,
}: {
  state: VoiceRoomSnapshot;
  setMuted: (value: boolean) => void;
}) {
  return (
    <>
      <button
        className="servers-primary"
        type="button"
        disabled={
          state.microphone.announcement === 'pending' && state.microphone.muted
        }
        onClick={() => setMuted(!state.microphone.muted)}
      >
        {state.microphone.muted ? 'Reactivar micrófono' : 'Silenciar micrófono'}
      </button>
      <p role={state.microphone.announcement === 'error' ? 'alert' : 'status'}>
        {voiceMicrophoneFeedback(state.microphone)}
      </p>
      {state.microphone.announcement === 'error' && (
        <button
          type="button"
          className="servers-back"
          onClick={() => setMuted(state.microphone.muted)}
        >
          Reintentar aviso
        </button>
      )}
    </>
  );
}

export function VoiceChannel(props: Props) {
  const { state, join, leave, setMuted, setParticipantMuted } =
    useVoiceAttempt(props);
  const busy = state.status === 'connecting' || state.status === 'microphone';
  return (
    <section className="voice-view">
      <button className="servers-back" onClick={props.back}>
        ← {props.serverName}
      </button>
      <header>
        <p className="servers-eyebrow">CANAL DE VOZ</p>
        <h1>{props.channelName}</h1>
        <p>Al unirte, el navegador te pedirá acceso al micrófono.</p>
      </header>
      <p role={state.status === 'error' ? 'alert' : 'status'}>
        {state.status === 'error'
          ? (state.error ?? labels.error)
          : labels[state.status]}
      </p>
      {(state.status === 'idle' ||
        state.status === 'left' ||
        state.status === 'error') && (
        <button
          className="servers-primary"
          type="button"
          onClick={join}
          disabled={props.entryDisabled}
        >
          {state.status === 'error' ? 'Reintentar voz' : 'Unirme a voz'}
        </button>
      )}
      {(busy || state.status === 'joined') && (
        <button className="servers-back" type="button" onClick={leave}>
          {busy ? 'Cancelar unión' : 'Salir de voz'}
        </button>
      )}
      {state.status === 'joined' && (
        <>
          <MicrophoneControls state={state} setMuted={setMuted} />
          <VoiceParticipants
            state={state}
            setParticipantMuted={setParticipantMuted}
          />
        </>
      )}
      <div className="voice-audio">
        {[...state.remoteStreams].map(([id, stream]) => (
          <RemoteAudio key={id} stream={stream} />
        ))}
      </div>
    </section>
  );
}
