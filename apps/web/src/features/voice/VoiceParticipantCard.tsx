import {
  useEffect,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { VoiceParticipant } from '@discordia/shared';
import { MessageAvatar } from '../messages/MessageAvatar';
import {
  ParticipantContextMenu,
  participantMenuTarget,
  type ParticipantMenuTarget,
} from './ParticipantContextMenu';
import { VoiceCamera } from './VoiceCamera';
import { VoiceIcon } from './VoiceCallControls';
import { useVoiceSession } from './VoiceSession';
import type { VoiceRoomSnapshot } from './voiceRoom';

function useParticipantMenuTrigger(enabled: boolean) {
  const [target, setTarget] = useState<ParticipantMenuTarget>();
  useEffect(() => {
    if (!enabled) setTarget(undefined);
  }, [enabled]);
  function open(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
    if (enabled) setTarget(participantMenuTarget(event));
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
      open(event);
  }
  return {
    target,
    open,
    close: () => setTarget(undefined),
    events: { onContextMenu: open, onKeyDown },
  };
}

function ParticipantPortrait({
  muted,
  silenced,
  speaking,
  src,
}: {
  muted: boolean;
  silenced: boolean;
  speaking: boolean;
  src?: string | null;
}) {
  return (
    <div className="voice-participant-portrait">
      <div className="voice-participant-avatar" data-speaking={speaking}>
        <MessageAvatar src={src} />
      </div>
      {(silenced || muted) && (
        <span
          className="voice-participant-microphone"
          data-muted="true"
          role="img"
          aria-label={
            silenced ? 'Audio y micrófono silenciados' : 'Micrófono silenciado'
          }
        >
          <VoiceIcon kind={silenced ? 'headset' : 'microphone'} off />
        </span>
      )}
    </div>
  );
}

function ParticipantOptionsButton({
  name,
  open,
}: {
  name: string;
  open: (event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <button
      type="button"
      className="voice-participant-menu-trigger"
      aria-label={`Opciones de audio de ${name}`}
      aria-haspopup="dialog"
      title={`Opciones de audio de ${name}`}
      onClick={open}
    >
      <span aria-hidden="true">•••</span>
    </button>
  );
}

function ParticipantVisual({
  camera,
  self,
  label,
  muted,
  silenced,
  speaking,
  src,
}: {
  camera?: MediaStream;
  self: boolean;
  label: string;
  muted: boolean;
  silenced: boolean;
  speaking: boolean;
  src?: string | null;
}) {
  return (
    <>
      {camera && (
        <VoiceCamera
          stream={camera}
          self={self}
          label={self ? 'Tu cámara' : `Cámara de ${label}`}
        />
      )}
      <ParticipantPortrait
        muted={muted}
        silenced={silenced}
        speaking={speaking}
        src={src}
      />
      <strong className="voice-participant-name" title={label}>
        {label}
        {self && <span className="voice-participant-self-label"> · Vos</span>}
      </strong>
    </>
  );
}

type ParticipantCardProps = {
  person: VoiceParticipant;
  index: number;
  state: VoiceRoomSnapshot;
  displayName?: string;
  ownAvatarUrl?: string | null;
  avatarUrl?: string | null;
  style?: CSSProperties;
};

export function VoiceParticipantCard({
  person,
  state,
  displayName,
  avatarUrl,
  style,
}: ParticipantCardProps) {
  const call = useVoiceSession();
  const self = person.participant_id === state.participantId;
  const camera = self
    ? state.localCamera
    : state.remoteCameras?.get(person.participant_id);
  const canControl = state.status === 'joined' && !self;
  const menu = useParticipantMenuTrigger(canControl);
  const label = displayName ?? 'Participante sin nombre';
  const speaking =
    Boolean(state.speakingParticipants?.has(person.participant_id)) &&
    !(self ? state.microphone.muted : person.muted);
  return (
    <li
      className={`voice-participant${self ? ' voice-participant--self' : ''}`}
      style={style}
      data-video={Boolean(camera)}
      data-speaking={speaking}
      tabIndex={canControl ? 0 : undefined}
      aria-label={`${label}${speaking ? ', Hablando' : ''}`}
      aria-haspopup={canControl ? 'dialog' : undefined}
      {...menu.events}
    >
      <ParticipantVisual
        camera={camera}
        self={self}
        label={label}
        muted={self ? state.microphone.muted : person.muted === true}
        silenced={Boolean(self ? call?.everyoneSilenced : person.deafened)}
        speaking={speaking}
        src={avatarUrl}
      />
      {canControl && <ParticipantOptionsButton name={label} open={menu.open} />}
      {canControl && menu.target && (
        <ParticipantContextMenu
          target={menu.target}
          participantId={person.participant_id}
          name={label}
          close={menu.close}
        />
      )}
    </li>
  );
}
