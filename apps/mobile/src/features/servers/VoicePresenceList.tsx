import { Avatar } from '../../components/ui/Avatar';
import { Icon } from '../../components/ui/Icon';
import { admin } from './AdministrationUI';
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
        <View
          key={participant.participant_id}
          style={[admin.row, { minHeight: 36 }]}
          accessibilityLabel={`${participant.displayName}, ${voiceParticipantMicrophoneLabel(participant)}`}>
          <Avatar size={24} />
          <View style={admin.grow}>
            <Text style={styles.hint}>{participant.displayName}</Text>
            {participant.customStatus ? (
              <Text style={styles.hint}>{participant.customStatus}</Text>
            ) : null}
          </View>
          {participant.muted && <Icon name="microphone" muted size={16} />}
        </View>
      ))}
      {failed && <ServerButton title="Reintentar participantes" onPress={retry} />}
    </View>
  );
}
