import { Text, View } from 'react-native';
import {
  voiceParticipantMicrophoneLabel,
  voicePresenceFeedback,
  type VoiceChannelPresence,
} from '@discordia/shared';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

export function VoicePresenceList({
  state,
  retry,
}: {
  state?: VoiceChannelPresence;
  retry: () => void;
}) {
  const feedback = voicePresenceFeedback(state);
  const failed =
    state?.status === 'error' || state?.status === 'unavailable' || state?.namesError;
  return (
    <View style={styles.voicePresence} accessibilityLiveRegion="polite">
      {feedback ? <Text style={styles.hint}>{feedback}</Text> : null}
      {state?.participants.map(participant => (
        <Text key={participant.participant_id} style={styles.text}>
          {participant.displayName} — {voiceParticipantMicrophoneLabel(participant)}
        </Text>
      ))}
      {failed && <ServerButton title="Reintentar participantes" onPress={retry} />}
    </View>
  );
}
