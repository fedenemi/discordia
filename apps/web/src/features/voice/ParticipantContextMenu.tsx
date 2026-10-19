import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { VoiceIcon } from './VoiceCallControls';
import { useVoiceSession } from './VoiceSession';

export type ParticipantMenuTarget = {
  trigger: HTMLElement;
  x: number;
  y: number;
};

export function participantMenuTarget(
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
): ParticipantMenuTarget {
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    trigger: event.currentTarget,
    x: 'clientX' in event && event.clientX ? event.clientX : rect.left,
    y: 'clientY' in event && event.clientY ? event.clientY : rect.bottom,
  };
}

function ParticipantVolumeSlider({
  name,
  volume,
  change,
}: {
  name: string;
  volume: number;
  change: (value: number) => void;
}) {
  const percent = Math.round(volume * 100);
  return (
    <label className="voice-participant-volume">
      <span>Volumen</span>
      <output aria-hidden="true">{percent}%</output>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value={percent}
        aria-label={`Volumen de ${name}`}
        aria-valuetext={`${percent} %`}
        onChange={(event) => change(event.currentTarget.valueAsNumber / 100)}
      />
    </label>
  );
}

function ParticipantPlaybackControls({
  participantId,
  name,
}: {
  participantId: string;
  name: string;
}) {
  const call = useVoiceSession();
  if (!call) return null;
  const volume = call.participantVolumes.get(participantId) ?? 1;
  const muted =
    call.state.locallyMutedParticipants.has(participantId) || volume === 0;
  return (
    <div className="voice-participant-playback">
      <button
        type="button"
        className="voice-control-button"
        aria-label={`${muted ? 'Volver a oír' : 'Silenciar para mí'} ${name}`}
        title={muted ? 'Volver a oír' : 'Silenciar para mí'}
        aria-pressed={muted}
        onClick={() => {
          if (muted && volume === 0)
            call.setParticipantVolume(participantId, 1);
          call.setParticipantMuted(participantId, !muted);
        }}
      >
        <VoiceIcon kind="audio" off={muted} />
      </button>
      <ParticipantVolumeSlider
        name={name}
        volume={volume}
        change={(value) => call.setParticipantVolume(participantId, value)}
      />
    </div>
  );
}

/** A native dialog escapes card clipping and contains focus around the volume
 * slider. It stays mounted while changing gain, closes on Escape/backdrop/resize
 * or outside scrolling, and restores the original card's focus on dismissal.
 */
function useParticipantMenu(target: ParticipantMenuTarget, close: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const menu = dialog.current!;
    menu.showModal();
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(target.x, innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(target.y, innerHeight - bounds.height - 8))}px`;
    return () => {
      menu.close();
      if (target.trigger.isConnected)
        target.trigger.focus({ preventScroll: true });
    };
  }, [target]);
  useEffect(() => {
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        dialog.current?.contains(event.target)
      )
        return;
      close();
    };
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [close]);
  return dialog;
}

export function ParticipantContextMenu({
  target,
  participantId,
  name,
  close,
}: {
  target: ParticipantMenuTarget;
  participantId: string;
  name: string;
  close: () => void;
}) {
  const dialog = useParticipantMenu(target, close);
  return (
    <dialog
      ref={dialog}
      className="voice-participant-menu"
      aria-label={`Audio de ${name}`}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <p className="voice-participant-menu-name">{name}</p>
      <ParticipantPlaybackControls participantId={participantId} name={name} />
    </dialog>
  );
}
