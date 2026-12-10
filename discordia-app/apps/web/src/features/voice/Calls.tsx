import {
  usePrivateCallOwner,
  usePrivateCallPresentation,
  usePrivateCallState,
  type PrivateCallSession,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';

import { Icon } from '../../design/icons';
import { popIn, riseIn } from '../../design/motion';
import { Avatar, Button, IconButton } from '../../design/primitives';
import {
  callVideoError,
  CallVideoStage,
  CallVideoToggles,
  useCallVideo,
} from './CallVideo';
import './voice.css';

type LayerProps = {
  owner: PrivateCallSession;
  names: ProfileSummariesReader;
};

type View = ReturnType<typeof usePrivateCallPresentation>;

/** Full-attention card for a call that is ringing on this device. */
function Incoming({ owner, view }: { owner: PrivateCallSession; view: View }) {
  return (
    <motion.div
      key="incoming"
      className="ui-scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <motion.div
        className="ui-modal call-incoming"
        role="alertdialog"
        aria-label={`Llamada entrante de ${view.name}`}
        variants={popIn}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        <span className="call-incoming__ring">
          <Avatar name={view.name} src={view.avatarUrl} size={72} />
        </span>
        <h2 className="ui-modal__title">{view.name}</h2>
        <p className="ui-modal__hint">{view.label}</p>
        <div className="ui-modal__actions">
          <Button variant="danger" onClick={owner.reject}>
            Rechazar
          </Button>
          <Button busy={view.state.pending} onClick={owner.accept}>
            Atender
          </Button>
        </div>
      </motion.div>
    </motion.div>
  );
}

/** Floating bar for an outgoing, active, remote or finished call. */
function CallBar({ owner, view }: { owner: PrivateCallSession; view: View }) {
  const { state } = view;
  const ended = state.call?.state === 'ended';
  // A call answered on another device can only be observed from here.
  const mine = state.selected && !ended;
  const video = useCallVideo(owner, mine && state.media === 'connected');
  return (
    <motion.div
      key="bar"
      className="call-bar"
      role="status"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      <Avatar name={view.name} src={view.avatarUrl} size={28} />
      <div className="call-bar__label">
        <strong>{view.name}</strong>
        <span>{state.error ?? callVideoError(video.view) ?? view.label}</span>
      </div>
      <CallVideoToggles {...video} />
      {mine ? (
        <IconButton
          label={state.muted ? 'Activar micrófono' : 'Silenciar micrófono'}
          danger={state.muted}
          aria-pressed={state.muted}
          onClick={owner.mute}
        >
          <Icon name={state.muted ? 'micOff' : 'mic'} />
        </IconButton>
      ) : null}
      {ended ? (
        <Button variant="ghost" onClick={owner.dismiss}>
          Cerrar
        </Button>
      ) : mine ? (
        <Button variant="danger" onClick={owner.end}>
          Cortar
        </Button>
      ) : null}
      <CallVideoStage view={video.view} name={view.name} />
    </motion.div>
  );
}

export function CallView({ owner, names }: LayerProps) {
  const view = usePrivateCallPresentation(owner, names);
  const { call, incoming } = view.state;
  return (
    <AnimatePresence>
      {!call ? null : incoming && call.state === 'ringing' ? (
        <Incoming owner={owner} view={view} />
      ) : (
        <CallBar owner={owner} view={view} />
      )}
    </AnimatePresence>
  );
}

/**
 * Private calls, drawn above every screen: an incoming call must be answerable
 * wherever the user is. Nothing renders without the calls provider.
 */
export function CallLayer({ names }: { names: ProfileSummariesReader }) {
  const owner = usePrivateCallOwner();
  return owner ? <CallView owner={owner} names={names} /> : null;
}

function StartCall({
  owner,
  conversationId,
}: {
  owner: PrivateCallSession;
  conversationId: string;
}) {
  const state = usePrivateCallState(owner);
  const busy = Boolean(state.call && state.call.state !== 'ended');
  return (
    <IconButton
      label="Llamar"
      disabled={busy || state.pending || state.connection !== 'ready'}
      onClick={() => owner.start(conversationId)}
    >
      <Icon name="phone" />
    </IconButton>
  );
}

/** Call button for a direct conversation that already exists on the server. */
export function StartCallButton({
  conversationId,
}: {
  conversationId: string | undefined;
}) {
  const owner = usePrivateCallOwner();
  if (!owner || !conversationId) return null;
  return <StartCall owner={owner} conversationId={conversationId} />;
}
