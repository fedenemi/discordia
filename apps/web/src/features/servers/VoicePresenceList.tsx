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

/** The observer supplies names and mute state without joining voice. The local
 * participation uses immediate audio choices; remote badges use the same declared
 * pair as joined cards, independently of Users-owned profile summaries.
 */
function ParticipantRow({
  participant,
  serverId,
  channelId,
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
  const silenced = self ? call?.everyoneSilenced : participant.deafened;
  const muted = self ? call?.state.microphone.muted : participant.muted;
  const speaking =
    inCall &&
    !muted &&
    Boolean(call?.state.speakingParticipants?.has(participant.participant_id));
  const status = microphoneStatus(Boolean(silenced), Boolean(muted), speaking);
  return (
    <li
      className="voice-presence-participant"
      data-speaking={speaking}
      aria-label={`${participant.displayName}${participant.customStatus ? `, ${participant.customStatus}` : ''}${status ? `, ${status}` : ''}`}
    >
      <MessageAvatar src={participant.avatarUrl} />
      <span className="voice-presence-name" title={participant.displayName}>
        {participant.displayName}
        {participant.customStatus && (
          <small className="member-custom-status">
            {participant.customStatus}
          </small>
        )}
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

function microphoneStatus(
  silenced: boolean,
  muted: boolean,
  speaking: boolean,
): string {
  return silenced
    ? 'Audio y micrófono silenciados'
    : muted
      ? 'Micrófono silenciado'
      : speaking
        ? 'Hablando'
        : '';
}
