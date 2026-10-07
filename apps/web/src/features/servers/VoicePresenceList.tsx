import {
  voiceParticipantMicrophoneLabel,
  voicePresenceFeedback,
  type VoiceChannelPresence,
} from '@discordia/shared';

export function VoicePresenceList({
  state,
  retry,
}: {
  state?: VoiceChannelPresence;
  retry: () => void;
}) {
  const feedback = voicePresenceFeedback(state);
  const failed =
    state?.status === 'error' ||
    state?.status === 'unavailable' ||
    state?.namesError;
  return (
    <div className="voice-presence" aria-live="polite">
      {feedback && <p>{feedback}</p>}
      {state?.participants.length ? (
        <ul aria-label="Participantes en voz">
          {state.participants.map((participant) => (
            <li key={participant.participant_id}>
              {participant.displayName} —{' '}
              {voiceParticipantMicrophoneLabel(participant)}
            </li>
          ))}
        </ul>
      ) : null}
      {failed && (
        <button type="button" onClick={retry}>
          Reintentar participantes
        </button>
      )}
    </div>
  );
}
