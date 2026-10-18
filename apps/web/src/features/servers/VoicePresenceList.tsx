import type {
  NamedVoiceParticipant,
  VoiceChannelPresence,
} from '@discordia/shared';
import { MessageAvatar } from '../messages/MessageAvatar';
import { VoiceIcon } from '../voice/VoiceCallControls';
import { sameVoiceChannel, useVoiceSession } from '../voice/VoiceSession';
import './voice-presence.css';

type Props = {
  state?: VoiceChannelPresence;
  serverId?: string;
  channelId?: string;
  ownAvatarUrl?: string | null;
};

/** The observer supplies names and mute state without joining voice. Only the
 * current local participation exposes silence-everyone and an own-profile photo;
 * remote photos and silence state are absent from the existing contracts.
 */
function ParticipantRow({
  participant,
  serverId,
  channelId,
  ownAvatarUrl,
}: Omit<Props, 'state'> & {
  participant: NamedVoiceParticipant;
}) {
  const call = useVoiceSession();
  const inCall = Boolean(
    call &&
    serverId &&
    channelId &&
    sameVoiceChannel(call.target, { serverId, channelId }),
  );
  const self =
    inCall && participant.participant_id === call?.state.participantId;
  const silenced = self && call?.everyoneSilenced;
  const muted = self ? call?.state.microphone.muted : participant.muted;
  const status = silenced
    ? 'Audio y micrófono silenciados'
    : muted
      ? 'Micrófono silenciado'
      : '';
  return (
    <li
      className="voice-presence-participant"
      data-speaking={
        inCall &&
        !muted &&
        Boolean(
          call?.state.speakingParticipants?.has(participant.participant_id),
        )
      }
      aria-label={`${participant.displayName}${status ? `, ${status}` : ''}`}
    >
      <MessageAvatar src={self ? ownAvatarUrl : undefined} />
      <span className="voice-presence-name" title={participant.displayName}>
        {participant.displayName}
      </span>
      {(silenced || muted) && (
        <span
          className="voice-presence-state"
          title={status}
          aria-hidden="true"
        >
          <VoiceIcon kind={silenced ? 'headset' : 'microphone'} off />
        </span>
      )}
    </li>
  );
}

export function VoicePresenceList({ state, ...props }: Props) {
  if (!state?.participants.length) return null;
  return (
    <div className="voice-presence" aria-live="polite">
      <ul aria-label="Participantes en voz">
        {state.participants.map((participant) => (
          <ParticipantRow
            key={participant.participant_id}
            participant={participant}
            {...props}
          />
        ))}
      </ul>
    </div>
  );
}
