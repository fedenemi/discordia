import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import {
  PrivateCallsProvider,
  usePrivateCallOwner,
  usePrivateCallState,
  usePrivateCallPresentation,
  type PrivateCallSession,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { openBrowserSocket } from '../../core/webChannelMessagesAdapter';
import { RemoteAudio } from '../voice/VoicePlayback';
import { webCallAudio } from './audio';
import './private-calls.css';

/** Browsing and hidden tabs retain Web audio. Page departure closes it; a
 * restored page reconnects read-only and requires a fresh explicit call.
 */
export function bindWebCallLifecycle(owner: PrivateCallSession) {
  const stop = () => owner.suspend();
  const resume = () => owner.resume();
  owner.resume();
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', resume);
  window.addEventListener('online', resume);
  return () => {
    window.removeEventListener('pagehide', stop);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('online', resume);
  };
}
export function WebPrivateCalls({
  base,
  refresh,
  names,
  children,
}: PropsWithChildren<{
  base: string;
  refresh: () => Promise<void>;
  names: ProfileSummariesReader;
}>) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const options = useMemo(
    () => ({
      base,
      refresh,
      audio: webCallAudio(setStream),
      open: openBrowserSocket,
      createId: () => crypto.randomUUID(),
    }),
    [base, refresh],
  );
  return (
    <PrivateCallsProvider
      options={options}
      bindLifecycle={bindWebCallLifecycle}
    >
      {children}
      <WebCallPanel names={names} />
      {stream && <RemoteAudio stream={stream} muted={false} volume={1} />}
    </PrivateCallsProvider>
  );
}
export function WebCallPanel({ names }: { names: ProfileSummariesReader }) {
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
  if (!state.call && !state.error && !state.pending) return null;
  const content = (
    <section className="private-call-panel" aria-label="Llamada privada">
      {state.call && (
        <>
          <h2>{name}</h2>
          <p role="status" aria-live={state.incoming ? 'assertive' : 'polite'}>
            {label}
          </p>
        </>
      )}
      {state.error && <p role="alert">{state.error}</p>}
      {state.pending && !state.call && <p role="status">Iniciando llamada…</p>}
      <CallActions owner={owner} />
    </section>
  );
  return state.incoming ? (
    <IncomingCall owner={owner}>{content}</IncomingCall>
  ) : (
    content
  );
}
/** Join the browser top layer so an incoming call is reachable even while a
 * Profile dialog is open. Native dialog focus containment/restore remains in
 * charge; Escape means reject, and never silently accepts or captures audio.
 */
function IncomingCall({
  owner,
  children,
}: PropsWithChildren<{ owner: PrivateCallSession }>) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    const focused = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (focused instanceof HTMLElement && focused.isConnected)
        focused.focus();
    };
  }, []);
  return (
    <dialog
      className="private-call-dialog"
      aria-label="Llamada entrante"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        owner.reject();
      }}
    >
      {children}
    </dialog>
  );
}
function CallActions({ owner }: { owner: PrivateCallSession }) {
  const state = usePrivateCallState(owner);
  return (
    <div className="private-call-actions">
      {state.pending && !state.call && (
        <button onClick={owner.end}>Cancelar llamada</button>
      )}
      {state.incoming && (
        <>
          <button disabled={state.pending} onClick={owner.accept}>
            Aceptar llamada
          </button>
          <button disabled={state.pending} onClick={owner.reject}>
            Rechazar llamada
          </button>
        </>
      )}
      {state.selected && (
        <>
          {state.call?.state === 'active' && (
            <button aria-pressed={state.muted} onClick={owner.mute}>
              {state.muted ? 'Activar micrófono' : 'Silenciar micrófono'}
            </button>
          )}
          <button className="private-call-end" onClick={owner.end}>
            {state.call?.state === 'ringing'
              ? 'Cancelar llamada'
              : 'Colgar llamada'}
          </button>
        </>
      )}
      {(state.call?.state === 'ended' || (!state.call && state.error)) && (
        <button onClick={owner.dismiss}>Cerrar llamada</button>
      )}
      {state.error && (
        <button onClick={owner.sync} disabled={state.connection !== 'ready'}>
          Consultar llamada
        </button>
      )}
    </div>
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
    <button
      type="button"
      className="dm-call-action"
      disabled={!conversationId || !owner.canStart()}
      title={
        !conversationId
          ? 'Enviá un mensaje para crear la conversación antes de llamar.'
          : 'Iniciar llamada de voz'
      }
      aria-label={`Llamar a ${name}`}
      onClick={() => {
        if (conversationId) owner.start(conversationId);
      }}
    >
      Llamar
    </button>
  );
}
