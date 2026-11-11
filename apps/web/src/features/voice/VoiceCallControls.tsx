import type { VoiceRoomSnapshot } from './voiceRoom';

const voiceIconShapes = {
  screen: (
    <>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8m-4-4v4M8 10l4-4 4 4m-4-4v8" />
    </>
  ),
  camera: (
    <>
      <rect x="2" y="5" width="14" height="14" rx="3" />
      <path d="m16 9 6-4v14l-6-4" />
    </>
  ),
  microphone: (
    <>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
    </>
  ),
  audio: (
    <>
      <path d="m11 4-6 5H2v6h3l6 5Z" />
      <path
        className="voice-icon-waves"
        d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"
      />
    </>
  ),
  headset: (
    <>
      <path d="M3 14v-3a9 9 0 0 1 18 0v3" />
      <rect x="3" y="12" width="4" height="7" rx="2" />
      <rect x="17" y="12" width="4" height="7" rx="2" />
    </>
  ),
  phone: (
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3.1 5.2 2 2 0 0 1 5.1 3h3a1 1 0 0 1 1 .8l.7 3.3a1 1 0 0 1-.3 1l-1.8 1.8a16 16 0 0 0 6.4 6.4l1.8-1.8a1 1 0 0 1 1-.3l3.3.7a1 1 0 0 1 .8 1Z" />
  ),
  people: (
    <>
      <circle cx="9" cy="7" r="3" />
      <path d="M3 21v-2a6 6 0 0 1 12 0v2m1-17a3 3 0 0 1 0 6m3 11v-2a6 6 0 0 0-2-4" />
    </>
  ),
};

export function VoiceIcon({
  kind,
  off = false,
}: {
  kind: keyof typeof voiceIconShapes;
  off?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-muted={off}
    >
      <g className="voice-icon-glyph">{voiceIconShapes[kind]}</g>
      {['microphone', 'audio', 'headset', 'camera'].includes(kind) && (
        <path d="m3 3 18 18" pathLength="1" className="voice-icon-slash" />
      )}
    </svg>
  );
}

type MicrophoneProps = {
  state: VoiceRoomSnapshot;
  setMuted: (muted: boolean) => void;
};

export function MicrophoneButton({ state, setMuted }: MicrophoneProps) {
  const muted = state.microphone.muted;
  const label = muted ? 'Reactivar micrófono' : 'Silenciar micrófono';
  return (
    <div className="voice-control">
      <button
        type="button"
        className="voice-control-button"
        aria-label={label}
        title={label}
        aria-pressed={muted}
        disabled={
          state.microphone.canSpeak === false ||
          (state.microphone.announcement === 'pending' && muted)
        }
        onClick={() => setMuted(!muted)}
      >
        <VoiceIcon kind="microphone" off={muted} />
      </button>
    </div>
  );
}

export function MicrophoneFeedback({ state, setMuted }: MicrophoneProps) {
  if (
    state.microphone.canSpeak === false &&
    state.microphone.announcement !== 'error'
  )
    return <p role="status">Solo escucha: tu rol no permite hablar.</p>;
  if (
    !state.microphone.trackAvailable &&
    state.microphone.muted &&
    state.microphone.announcement !== 'error'
  )
    return <p role="status">Activá el micrófono para hablar.</p>;
  if (
    state.microphone.announcement !== 'error' &&
    state.microphone.trackAvailable
  )
    return null;
  return (
    <div className="voice-microphone-feedback">
      <p role="alert">
        {state.microphone.error ??
          (state.microphone.trackAvailable
            ? 'No pudimos confirmar el estado del micrófono.'
            : 'Micrófono no disponible. Salí de la llamada y volvé a unirte.')}
      </p>
      {state.microphone.announcement === 'error' && (
        <button
          type="button"
          className="voice-feedback-retry"
          onClick={() => setMuted(state.microphone.muted)}
        >
          Reintentar aviso
        </button>
      )}
    </div>
  );
}

type CallControlsProps = MicrophoneProps & {
  setCamera?: (enabled: boolean) => void;
  setScreen?: (enabled: boolean) => void;
  everyoneSilenced: boolean;
  toggleEveryoneSilenced: () => void;
  join: () => void;
  leave: () => void;
  entryDisabled?: boolean;
};

export function CameraButton({
  state,
  setCamera,
}: Pick<CallControlsProps, 'state' | 'setCamera'>) {
  const enabled =
    state.camera?.status === 'on' || state.camera?.status === 'starting';
  const label = enabled ? 'Apagar cámara' : 'Activar cámara';
  return (
    <div className="voice-control">
      <button
        type="button"
        className="voice-control-button"
        aria-label={label}
        title={label}
        aria-pressed={enabled}
        aria-busy={state.camera?.pending}
        disabled={Boolean(state.camera?.pending && !enabled)}
        onClick={() => setCamera?.(!enabled)}
      >
        <VoiceIcon kind="camera" off={!enabled} />
      </button>
    </div>
  );
}

export function ScreenButton({
  state,
  setScreen,
}: Pick<CallControlsProps, 'state' | 'setScreen'>) {
  const enabled =
    state.screen?.status === 'on' || state.screen?.status === 'starting';
  const label =
    state.screen?.status === 'starting'
      ? 'Cancelar compartir pantalla'
      : enabled
        ? 'Dejar de compartir pantalla'
        : 'Compartir pantalla';
  return (
    <div className="voice-control">
      <button
        type="button"
        className="voice-control-button"
        aria-label={label}
        title={label}
        aria-pressed={enabled}
        aria-busy={state.screen?.pending}
        disabled={Boolean(state.screen?.pending && !enabled)}
        onClick={() => setScreen?.(!enabled)}
      >
        <VoiceIcon kind="screen" />
      </button>
    </div>
  );
}

export function SilenceEveryoneButton({
  everyoneSilenced,
  toggleEveryoneSilenced,
}: Pick<CallControlsProps, 'everyoneSilenced' | 'toggleEveryoneSilenced'>) {
  const label = everyoneSilenced ? 'Volver a escuchar' : 'Silenciar a todos';
  return (
    <div className="voice-control">
      <button
        type="button"
        className="voice-control-button"
        aria-label={label}
        title={label}
        aria-pressed={everyoneSilenced}
        onClick={toggleEveryoneSilenced}
      >
        <VoiceIcon kind="headset" off={everyoneSilenced} />
      </button>
    </div>
  );
}

function CallAction({
  state,
  join,
  leave,
  entryDisabled,
}: Pick<CallControlsProps, 'state' | 'join' | 'leave' | 'entryDisabled'>) {
  const busy = state.status === 'connecting' || state.status === 'microphone';
  if (state.status === 'joined' || busy) {
    return (
      <div className="voice-control">
        <button
          type="button"
          className="voice-control-button voice-hangup"
          aria-label={busy ? 'Cancelar unión' : 'Salir de voz'}
          title={busy ? 'Cancelar unión' : 'Salir de voz'}
          onClick={leave}
        >
          <VoiceIcon kind="phone" />
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="voice-join"
      onClick={join}
      disabled={entryDisabled}
    >
      <VoiceIcon kind="phone" />
      {state.status === 'error' ? 'Reintentar voz' : 'Unirme a voz'}
    </button>
  );
}

function VoiceCallControls({
  setCamera,
  setScreen,
  state,
  setMuted,
  everyoneSilenced,
  toggleEveryoneSilenced,
  join,
  leave,
  entryDisabled,
}: CallControlsProps) {
  const joined = state.status === 'joined';
  return (
    <div
      className="voice-call-controls"
      role="group"
      aria-label="Controles de llamada"
    >
      {joined && (
        <>
          <MicrophoneButton state={state} setMuted={setMuted} />
          <CameraButton state={state} setCamera={setCamera} />
          <ScreenButton state={state} setScreen={setScreen} />
          <SilenceEveryoneButton
            everyoneSilenced={everyoneSilenced}
            toggleEveryoneSilenced={toggleEveryoneSilenced}
          />
        </>
      )}
      <CallAction
        state={state}
        join={join}
        leave={leave}
        entryDisabled={entryDisabled}
      />
    </div>
  );
}

export function VoiceCallFooter(props: CallControlsProps) {
  const joined = props.state.status === 'joined';
  return (
    <footer className="voice-call-footer">
      {joined && (
        <MicrophoneFeedback state={props.state} setMuted={props.setMuted} />
      )}
      {!joined && props.entryDisabled && (
        <p className="voice-join-hint">
          Esperá a que se actualice el acceso al canal para unirte.
        </p>
      )}
      {joined && props.state.cameraError && (
        <p role="alert">{props.state.cameraError}</p>
      )}
      {joined && props.state.screenError && (
        <p role="alert">{props.state.screenError}</p>
      )}
      <VoiceCallControls {...props} />
    </footer>
  );
}
