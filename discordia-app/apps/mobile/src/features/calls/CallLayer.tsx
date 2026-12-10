import {
  useActionToasts,
  usePrivateCallOwner,
  usePrivateCallPresentation,
  useVoiceRoom,
  useVoiceRoomOwner,
  type PrivateCallSession,
  type PrivateCallView,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  FadeInDown,
  FadeOutDown,
  useReducedMotion,
} from 'react-native-reanimated';

import { Icon, type IconName } from '../../design/icons';
import { PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import {
  audioSurvivesHidden,
  syncAudioSession,
  useMicrophoneGranted,
} from '../../platform/audioSession';
import { haptic } from '../../platform/haptics';
import { dismissCallNotices } from '../../platform/push';
import { readProfileSummaries } from '../../platform/services';
import { useForeground } from '../../platform/useForeground';
import { hostVisible, onHostHidden } from '../../platform/voiceVisibility';
import { setPrivateCallSpeaker } from '../../platform/webrtc';
import { useWorkspaceNavigation } from '../../shell/navigation';
import { voiceChannelName } from '../voice/useSpeaking';
import {
  audioSessionWant,
  callBarModel,
  liveAudio,
  liveAudioCue,
  type CallBarModel,
  type LiveAudio,
} from '../voice/voiceModel';
import type { AudioSessionWant } from '../../platform/audioSessionModel';
import { CallOverlay } from './CallOverlay';
import { stopCamera } from './callVideoModel';

type BarAction = {
  label: string;
  icon: IconName;
  danger?: boolean;
  onPress: () => void;
};

function BarButton({ action }: { action: BarAction }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={action.label}
      hitSlop={8}
      onPress={action.onPress}
      style={[
        styles.button,
        { backgroundColor: action.danger ? colors.danger : colors.surface3 },
      ]}>
      <Icon
        name={action.icon}
        size={20}
        color={action.danger ? colors.onAccent : colors.textStrong}
      />
    </PressableScale>
  );
}

type BarProps = {
  model: CallBarModel;
  actions: readonly BarAction[];
  onOpen: () => void;
};

/**
 * The strip above the tab bar that keeps live audio in reach from anywhere in
 * the app. Tapping its text opens the room or the call; its buttons act on the
 * audio directly, so muting or hanging up never needs navigation.
 */
function Bar({ model, actions, onOpen }: BarProps) {
  const { colors, spacing, fontSize } = useTheme();
  const reduced = useReducedMotion();
  return (
    <Animated.View
      entering={reduced ? undefined : FadeInDown.springify().damping(22)}
      exiting={reduced ? undefined : FadeOutDown.duration(140)}
      style={[
        styles.bar,
        {
          gap: spacing.sm,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
          backgroundColor: colors.surface2,
          borderTopColor: colors.success,
        },
      ]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${model.title}. ${model.detail}`}
        onPress={onOpen}
        style={styles.fill}>
        <View style={[styles.title, { gap: spacing.xs }]}>
          {model.kind === 'room' ? (
            <Icon name="volume" size={16} color={colors.textMuted} />
          ) : null}
          <Text
            numberOfLines={1}
            style={{ flexShrink: 1, color: colors.textStrong, fontWeight: '800' }}>
            {model.title}
          </Text>
        </View>
        <Text
          numberOfLines={1}
          accessibilityLiveRegion="polite"
          style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
          {model.detail}
        </Text>
      </PressableScale>
      {actions.map(action => (
        <BarButton key={action.label} action={action} />
      ))}
    </Animated.View>
  );
}

/** Buttons for a private call: nothing for a call held on another device. */
function callActions(model: CallBarModel, owner: PrivateCallSession): BarAction[] {
  if (model.kind !== 'call') return [];
  if (model.ended) {
    return [{ label: 'Cerrar', icon: 'close', onPress: owner.dismiss }];
  }
  if (!model.own) return [];
  return [
    {
      label: model.muted ? 'Activar micrófono' : 'Silenciar micrófono',
      icon: model.muted ? 'micOff' : 'mic',
      onPress: owner.mute,
    },
    { label: 'Colgar', icon: 'phoneOff', danger: true, onPress: owner.end },
  ];
}

type RoomBarProps = { call?: PrivateCallView; contact: string; onOpenCall: () => void };

/** Confirm by touch that audio started or stopped, wherever the user is. */
function useLiveAudioHaptics(live: LiveAudio) {
  const previous = useRef(live);
  useEffect(() => {
    const cue = liveAudioCue(previous.current, live);
    previous.current = live;
    if (cue) haptic(cue);
  }, [live]);
}

/**
 * Keep Android's foreground audio session in step with live audio, so a room
 * or a call goes on while the app is hidden. The session is requested when a
 * join or a call starts (the app is on screen then, which Android requires)
 * and released when it ends. If it ends while the app is hidden, the calls
 * socket is suspended as it would have been on hiding: nothing keeps it alive
 * any more, and it reconnects when the app returns.
 */
function useBackgroundAudio(live: LiveAudio, want: AudioSessionWant | undefined) {
  const calls = usePrivateCallOwner();
  const { kind, text, microphone } = want ?? {};
  useEffect(() => {
    syncAudioSession(
      kind ? { kind, text: text ?? '', microphone: microphone === true } : undefined,
    );
  }, [kind, text, microphone]);
  useEffect(() => {
    if (live === 'none' && !hostVisible()) calls?.suspend();
  }, [live, calls]);
  useEffect(() => () => syncAudioSession(undefined), []);
}

/** The bar for whichever of the room and the call is live, or nothing. */
function LiveBar({ call, contact, onOpenCall }: RoomBarProps) {
  const room = useVoiceRoom();
  const live = liveAudio(room, call);
  useLiveAudioHaptics(live);
  const microphone = useMicrophoneGranted(`${live}:${room.microphone ? 'mic' : ''}`);
  useBackgroundAudio(
    live,
    audioSessionWant(room, voiceChannelName(room.channelId), call, contact, microphone),
  );
  const roomOwner = useVoiceRoomOwner();
  const callOwner = usePrivateCallOwner();
  const navigation = useWorkspaceNavigation();
  const model = callBarModel(room, voiceChannelName(room.channelId), call, contact);
  if (!model) return null;
  if (model.kind === 'call') {
    return (
      <Bar
        model={model}
        actions={callOwner ? callActions(model, callOwner) : []}
        onOpen={onOpenCall}
      />
    );
  }
  const actions: BarAction[] = [
    {
      label: model.muted ? 'Activar micrófono' : 'Silenciar micrófono',
      icon: model.muted ? 'micOff' : 'mic',
      onPress: () => roomOwner?.setMuted(!model.muted),
    },
    {
      label: 'Salir del canal de voz',
      icon: 'phoneOff',
      danger: true,
      onPress: () => roomOwner?.leave(),
    },
  ];
  return (
    <Bar
      model={model}
      actions={actions}
      onOpen={() => {
        if (room.serverId && room.channelId) {
          navigation.openChannel(room.serverId, room.channelId);
        }
      }}
    />
  );
}

/** Bar and full-screen overlay for a login that can place private calls. */
function WithCalls({ owner }: { owner: PrivateCallSession }) {
  const { state, label, name, avatarUrl } = usePrivateCallPresentation(
    owner,
    readProfileSummaries,
  );
  // Expansion is remembered per call, so a new call never opens expanded
  // because the previous one was.
  const [expandedFor, setExpandedFor] = useState<string>();
  const [speakerFor, setSpeakerFor] = useState<string>();
  const callId = state.call?.id;
  const foreground = useForeground();
  // The call is on screen here, so its ringing notification has done its job.
  useEffect(() => {
    if (callId && foreground) void dismissCallNotices(callId);
  }, [callId, foreground]);
  const expanded = Boolean(callId) && expandedFor === callId;
  const speaker = Boolean(callId) && speakerFor === callId;
  const visible = Boolean(state.call) && (state.incoming || expanded);
  return (
    <>
      <LiveBar call={state} contact={name} onOpenCall={() => setExpandedFor(callId)} />
      <CallOverlay
        visible={visible}
        owner={owner}
        state={state}
        label={label ?? ''}
        name={name}
        avatarUrl={avatarUrl}
        speaker={speaker}
        onToggleSpeaker={() =>
          void setPrivateCallSpeaker(!speaker).then(on =>
            setSpeakerFor(on ? callId : undefined),
          )
        }
        onAccept={() => {
          setExpandedFor(callId);
          owner.accept();
        }}
        onMinimize={() => setExpandedFor(undefined)}
      />
    </>
  );
}

/**
 * Everything about live audio that must outlive navigation: the floating bar,
 * the incoming-call overlay, the notice explaining why a voice room ended, and
 * what happens when the app stops being visible. With the foreground audio
 * session held the room continues; without it the room is left, because
 * Android gives a hidden app no reliable microphone or socket and the room
 * would otherwise show a participant who is not really there.
 */
export function CallLayer() {
  const calls = usePrivateCallOwner();
  const room = useVoiceRoom();
  const roomOwner = useVoiceRoomOwner();
  const publish = useActionToasts()?.publish;
  const { notice } = room;

  useEffect(() => {
    if (notice) publish?.(notice, 'error', 'voice-room-ended');
  }, [notice, publish]);

  useEffect(() => {
    if (!roomOwner) return;
    return onHostHidden(reason => {
      if (!audioSurvivesHidden('room', reason)) return roomOwner.leave();
      // The room goes on in the background, but without its camera.
      stopCamera(roomOwner.video());
    });
  }, [roomOwner]);

  return calls ? <WithCalls owner={calls} /> : <LiveBar contact="" onOpenCall={noop} />;
}

const noop = () => undefined;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  title: { flexDirection: 'row', alignItems: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 2 },
  button: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
