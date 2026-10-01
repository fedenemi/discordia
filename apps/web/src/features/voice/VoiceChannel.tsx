// apps/web/src/features/voice/VoiceChannel.tsx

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
    if (!audio.current) return;
    audio.current.srcObject = stream;
    void audio.current.play().catch(() => undefined);
    return () => {
      if (audio.current) audio.current.srcObject = null;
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

export function VoiceChannel({
  serverId,
  channelId,
  serverName,
  channelName,
  refreshSession,
  back,
}: Props) {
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
    room.current = new WebVoiceRoom({
      apiBaseUrl: loadWebConfig().apiBaseUrl,
      serverId,
      channelId,
      refreshSession,
      onChange: setState,
    });
    void room.current.join();
  }

  const busy = state.status === 'connecting' || state.status === 'microphone';
  const labels = {
    idle: 'Todavía no estás en voz.',
    microphone: 'Esperando permiso para usar el micrófono…',
    connecting: 'Comprobando acceso al canal…',
    joined: 'Estás en el canal de voz.',
    error: state.error ?? 'No pudimos conectar la llamada.',
  };

  return (
    <section className="voice-view">
      <button className="servers-back" onClick={back}>
        ← {serverName}
      </button>
      <header>
        <p className="servers-eyebrow">CANAL DE VOZ</p>
        <h1>{channelName}</h1>
        <p>Al unirte, el navegador te pedirá acceso al micrófono.</p>
      </header>
      <p role={state.status === 'error' ? 'alert' : 'status'}>
        {labels[state.status]}
      </p>
      {(state.status === 'idle' || state.status === 'error') && (
        <button className="servers-primary" type="button" onClick={join}>
          {state.status === 'error' ? 'Reintentar voz' : 'Unirme a voz'}
        </button>
      )}
      {busy && <p>Podés volver al servidor para cancelar.</p>}
      {state.status === 'joined' && (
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
      )}
      <div className="voice-audio">
        {[...state.remoteStreams].map(([id, stream]) => (
          <RemoteAudio key={id} stream={stream} />
        ))}
      </div>
    </section>
  );
}
