import {
  CameraButton,
  ScreenButton,
  MicrophoneButton,
  MicrophoneFeedback,
  SilenceEveryoneButton,
  VoiceIcon,
} from './VoiceCallControls';
import { useVoiceSession } from './VoiceSession';
import './voice-connection.css';

/** Both sidebars describe the same workspace call, even in another server.
 * Opening the call only navigates; the controls share microphone, playback and
 * departure state with the full call screen.
 */
export function VoiceConnectionIndicator({
  rail = false,
  beforeOpen,
  serverId,
}: {
  rail?: boolean;
  beforeOpen?: () => void;
  serverId?: string;
}) {
  const call = useVoiceSession();
  if (
    !call?.target ||
    call.state.status === 'idle' ||
    call.state.status === 'left' ||
    (serverId !== undefined && call.target.serverId !== serverId)
  )
    return null;
  const { target, state } = call;
  const joined = state.status === 'joined';
  const label = `${target.channelName} · ${target.serverName}`;
  return (
    <section
      className={`voice-connection${rail ? ' voice-connection--rail' : ''}`}
      aria-label={`Llamada de voz: ${label}`}
      data-status={state.status}
    >
      <button
        type="button"
        className="voice-connection-open"
        title={`Volver a la llamada: ${label}`}
        aria-label={`Volver a la llamada: ${label}`}
        onClick={() => {
          beforeOpen?.();
          call.openCall();
        }}
      >
        <span className="voice-connection-icon">
          <VoiceIcon kind="headset" off={call.everyoneSilenced} />
        </span>
        <span className="voice-connection-details">
          <span className="voice-connection-status">
            {joined
              ? 'En voz'
              : state.status === 'error'
                ? 'Sin conexión'
                : 'Conectando…'}
          </span>
          <strong>{target.channelName}</strong>
          <span className="voice-connection-server">{target.serverName}</span>
        </span>
      </button>
      <VoiceConnectionControls />
      {state.status === 'error' && <p role="alert">{state.error}</p>}
    </section>
  );
}

function VoiceConnectionControls() {
  const call = useVoiceSession();
  if (!call) return null;
  const joined = call.state.status === 'joined';
  return (
    <>
      <div
        className="voice-connection-controls"
        role="group"
        aria-label="Controles de llamada"
      >
        {joined && (
          <>
            <MicrophoneButton state={call.state} setMuted={call.setMuted} />
            <CameraButton state={call.state} setCamera={call.setCamera} />
            <ScreenButton state={call.state} setScreen={call.setScreen} />
            <SilenceEveryoneButton
              everyoneSilenced={call.everyoneSilenced}
              toggleEveryoneSilenced={call.toggleEveryoneSilenced}
            />
          </>
        )}
        <button
          type="button"
          className="voice-connection-leave"
          aria-label="Salir de voz"
          title="Salir de voz"
          onClick={call.leave}
        >
          <VoiceIcon kind="phone" />
        </button>
      </div>
      {joined && call.state.cameraError && (
        <p role="alert">{call.state.cameraError}</p>
      )}
      {joined && call.state.screenError && (
        <p role="alert">{call.state.screenError}</p>
      )}
      {joined && (
        <MicrophoneFeedback state={call.state} setMuted={call.setMuted} />
      )}
    </>
  );
}
