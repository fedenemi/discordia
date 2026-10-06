import { useEffect, useRef, useState } from 'react';
import type { RefreshSessionHandler } from '@discordia/shared';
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
}>;

const initial: VoiceRoomSnapshot = {
  status: 'idle',
  participants: [],
  remoteStreams: new Map(),
  connectedPeers: 0,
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
  useEffect(
    () => () => {
      room.current?.close();
      room.current = null;
    },
    [],
  );

  function join() {
    room.current?.close();
    const attempt = new WebVoiceRoom({
      apiBaseUrl: loadWebConfig().apiBaseUrl,
      serverId,
      channelId,
      refreshSession,
      onChange: (next) => {
        if (room.current === attempt) setState(next);
      },
    });
    room.current = attempt;
    void attempt.join();
  }

  function leave() {
    room.current?.leave();
    room.current = null;
  }

  return { state, join, leave };
}

const labels = {
  idle: 'Todavía no estás en voz.',
  microphone: 'Esperando permiso para usar el micrófono…',
  connecting: 'Comprobando acceso al canal…',
  joined: 'Estás en el canal de voz.',
  left: 'Saliste de voz. El micrófono y el audio están apagados.',
  error: 'No pudimos conectar la llamada.',
};

function VoiceParticipants({ state }: { state: VoiceRoomSnapshot }) {
  return (
    <div>
      <h2>Participantes ({state.participants.length})</h2>
      <ul>
        {state.participants.map((person, index) => (
          <li key={person.participant_id}>Participante {index + 1}</li>
        ))}
      </ul>
      <p>Conexiones de audio: {state.connectedPeers}</p>
      {state.error && <p role="alert">{state.error}</p>}
      <p>Si el navegador bloquea el audio, usá sus controles.</p>
    </div>
  );
}

export function VoiceChannel(props: Props) {
  const { state, join, leave } = useVoiceAttempt(props);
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
        <button className="servers-primary" type="button" onClick={join}>
          {state.status === 'error' ? 'Reintentar voz' : 'Unirme a voz'}
        </button>
      )}
      {(busy || state.status === 'joined') && (
        <button className="servers-back" type="button" onClick={leave}>
          {busy ? 'Cancelar unión' : 'Salir de voz'}
        </button>
      )}
      {state.status === 'joined' && <VoiceParticipants state={state} />}
      <div className="voice-audio">
        {[...state.remoteStreams].map(([id, stream]) => (
          <RemoteAudio key={id} stream={stream} />
        ))}
      </div>
    </section>
  );
}
