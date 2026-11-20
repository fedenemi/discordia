import {
  useVoiceRoom,
  useVoiceRoomOwner,
  voiceMicrophoneFeedback,
  voicePresenceFeedback,
  type ServerChannel,
  type VoiceChannelPresence,
  type VoiceRoomView,
} from '@discordia/shared';
import { useEffect, useMemo } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { Icon } from '../../design/icons';
import { Avatar, Button } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { CallCameraButtons } from '../calls/CallVideo';
import { callVideoError } from '../calls/callVideoModel';
import { RoomVideoStage, useRoomVideo, type RoomVideo } from './RoomVideo';
import { rememberVoiceChannel, useSpeaking } from './useSpeaking';
import { voiceSeats, type VoiceProfile, type VoiceSeat } from './voiceModel';

const AVATAR = 64;

/** Accent ring around a speaking seat; it pulses unless motion is reduced. */
function SpeakingRing({ speaking }: { speaking: boolean }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.set(
      speaking && !reduced
        ? withRepeat(withTiming(1.12, { duration: 420 }), -1, true)
        : withTiming(1, { duration: 120 }),
    );
  }, [pulse, reduced, speaking]);
  const ring = useAnimatedStyle(() => ({ transform: [{ scale: pulse.get() }] }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ring,
        { borderColor: speaking ? colors.success : 'transparent' },
        ring,
      ]}
    />
  );
}

function SeatTile({ seat, speaking }: { seat: VoiceSeat; speaking: boolean }) {
  const { colors, spacing, fontSize } = useTheme();
  const state = seat.deafened
    ? 'no escucha'
    : seat.muted
      ? 'micrófono silenciado'
      : speaking
        ? 'hablando'
        : 'micrófono activo';
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      accessible
      accessibilityLabel={`${seat.name}${seat.self ? ' (vos)' : ''}, ${state}`}
      style={[styles.seat, { gap: spacing.xs, padding: spacing.sm }]}>
      <View style={styles.avatar}>
        <SpeakingRing speaking={speaking} />
        <Avatar name={seat.name} uri={seat.avatarUrl} size={AVATAR} />
        {seat.muted || seat.deafened ? (
          <View style={[styles.badge, { backgroundColor: colors.surface0 }]}>
            <Icon
              name={seat.deafened ? 'headphonesOff' : 'micOff'}
              size={12}
              color={colors.danger}
            />
          </View>
        ) : null}
      </View>
      <Text
        numberOfLines={1}
        style={{ color: colors.textStrong, fontSize: fontSize('caption') }}>
        {seat.name}
        {seat.self ? ' (vos)' : ''}
      </Text>
      {seat.canSpeak ? null : (
        <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
          Solo escucha
        </Text>
      )}
    </Animated.View>
  );
}

type ControlsProps = { room: VoiceRoomView; video: RoomVideo };

/** Mute, deafen, video and leave for the room the user is in. */
function Controls({ room, video }: ControlsProps) {
  const { colors, spacing, fontSize } = useTheme();
  const owner = useVoiceRoomOwner();
  const microphone = room.microphone;
  const muted = microphone?.muted ?? false;
  const deafened = microphone?.deafened ?? false;
  return (
    <View style={{ gap: spacing.sm, padding: spacing.md }}>
      <Text
        accessibilityLiveRegion="polite"
        style={{
          color: colors.textMuted,
          fontSize: fontSize('caption'),
          textAlign: 'center',
        }}>
        {callVideoError(video.view) ??
          (microphone ? voiceMicrophoneFeedback(microphone) : 'Conectando…')}
      </Text>
      <View style={[styles.row, { gap: spacing.sm }]}>
        <Button
          variant="ghost"
          label={muted ? 'Activar micrófono' : 'Silenciar'}
          disabled={!microphone || microphone.canSpeak === false}
          onPress={() => owner?.setMuted(!muted)}
        />
        <Button
          variant="ghost"
          label={deafened ? 'Volver a escuchar' : 'Dejar de escuchar'}
          disabled={!microphone}
          onPress={() => owner?.setDeafened(!deafened)}
        />
        <CallCameraButtons video={video} />
        <Button variant="danger" label="Salir" onPress={() => owner?.leave()} />
      </View>
    </View>
  );
}

export type VoiceRoomPaneProps = {
  serverId: string;
  channel: ServerChannel;
  /** Roster seen through the presence watch; also the source of names. */
  presence?: VoiceChannelPresence;
};

/** Seats of the room: the live roster when inside, the watched one otherwise. */
function useSeats(room: VoiceRoomView, inside: boolean, presence?: VoiceChannelPresence) {
  const watched = presence?.participants;
  return useMemo(() => {
    const profiles = new Map<string, VoiceProfile>(
      (watched ?? []).map(item => [item.user_id, item]),
    );
    return inside && room.status === 'joined'
      ? voiceSeats(room.participants, room.participantId, profiles)
      : voiceSeats(watched ?? [], undefined, profiles);
  }, [inside, room.participantId, room.participants, room.status, watched]);
}

/**
 * The centre pane for a voice channel. Outside the room it previews who is
 * there and offers to join; inside it shows every seat with its microphone
 * state and a ring on whoever is speaking, plus the user's own controls.
 * Leaving the pane does not leave the room: voice continues while the user
 * reads other channels, and the floating bar keeps the controls reachable.
 */
export function VoiceRoomPane({ serverId, channel, presence }: VoiceRoomPaneProps) {
  const { colors, spacing } = useTheme();
  const room = useVoiceRoom();
  const owner = useVoiceRoomOwner();
  const inside = room.status !== 'idle' && room.channelId === channel.id;
  const seats = useSeats(room, inside, presence);
  const joined = inside && room.status === 'joined';
  const speaking = useSpeaking(seats, joined);
  // Listen-only members cannot speak, so they are not offered video either.
  const video = useRoomVideo(owner, joined && room.microphone?.canSpeak !== false);

  function join() {
    rememberVoiceChannel(channel.id, channel.name);
    owner?.join(serverId, channel.id);
  }

  return (
    <View style={styles.fill}>
      <RoomVideoStage video={video} seats={seats} />
      <FlatList
        style={styles.fill}
        data={seats}
        numColumns={3}
        keyExtractor={seat => seat.participantId}
        contentContainerStyle={{ padding: spacing.md }}
        ListEmptyComponent={
          <Text style={{ color: colors.textMuted, textAlign: 'center' }}>
            {inside ? 'Conectando…' : voicePresenceFeedback(presence)}
          </Text>
        }
        renderItem={({ item }) => (
          <SeatTile
            seat={item}
            speaking={speaking.get(item.participantId)?.speaking === true}
          />
        )}
      />
      {inside ? (
        <Controls room={room} video={video} />
      ) : (
        <View style={{ padding: spacing.md }}>
          <Button label="Unirme al canal de voz" onPress={join} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  seat: { flex: 1 / 3, alignItems: 'center' },
  avatar: { width: AVATAR, height: AVATAR },
  ring: {
    position: 'absolute',
    top: -4,
    left: -4,
    right: -4,
    bottom: -4,
    borderWidth: 3,
    borderRadius: (AVATAR + 8) * 0.34,
  },
  badge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
