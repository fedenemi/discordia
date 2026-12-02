import type { PrivateCallSession, PrivateCallView } from '@discordia/shared';
import { useEffect } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar, Button, LinkText } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { callSpeakerAvailable } from '../../platform/voiceVisibility';
import {
  CallCameraButtons,
  CallVideoStage,
  useCallVideo,
  type CallVideo,
} from './CallVideo';
import { callVideoError, callVideoTiles } from './callVideoModel';

const AVATAR = 112;

/** Slow halo behind the avatar while the call is ringing. */
function RingingHalo({ active }: { active: boolean }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const pulse = useSharedValue(0);
  useEffect(() => {
    pulse.set(
      active && !reduced
        ? withRepeat(withTiming(1, { duration: 1100 }), -1, false)
        : withTiming(0, { duration: 150 }),
    );
  }, [active, pulse, reduced]);
  const halo = useAnimatedStyle(() => ({
    opacity: 0.5 * (1 - pulse.get()),
    transform: [{ scale: 1 + pulse.get() * 0.6 }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.halo, { backgroundColor: colors.accent }, halo]}
    />
  );
}

/**
 * Loudspeaker toggle for the call in progress. The route is native; when it
 * cannot be changed the switch stays where the device actually is.
 */
function SpeakerButton({
  speaker,
  onToggle,
}: {
  speaker: boolean;
  onToggle: () => void;
}) {
  if (!callSpeakerAvailable) return null;
  return (
    <Button
      variant="ghost"
      label={speaker ? 'Usar auricular' : 'Usar altavoz'}
      onPress={onToggle}
    />
  );
}

type ActionsProps = {
  owner: PrivateCallSession;
  state: PrivateCallView;
  speaker: boolean;
  onToggleSpeaker: () => void;
  onAccept: () => void;
};

/** The buttons that fit the call's state on this device. */
function Actions({
  owner,
  state,
  speaker,
  onToggleSpeaker,
  onAccept,
  video,
}: ActionsProps & { video: CallVideo }) {
  const { spacing } = useTheme();
  const call = state.call;
  if (!call) return null;
  if (call.state === 'ended') {
    return <Button variant="ghost" label="Cerrar" onPress={owner.dismiss} />;
  }
  if (state.incoming) {
    return (
      <View style={[styles.row, { gap: spacing.md }]}>
        <Button
          variant="danger"
          label="Rechazar"
          busy={state.pending}
          onPress={owner.reject}
        />
        <Button label="Atender" busy={state.pending} onPress={onAccept} />
      </View>
    );
  }
  // Answered or placed on another device: this one can only watch.
  if (!state.selected) return null;
  return (
    <View style={[styles.row, { gap: spacing.md }]}>
      <Button
        variant="ghost"
        label={state.muted ? 'Activar micrófono' : 'Silenciar'}
        onPress={owner.mute}
      />
      <CallCameraButtons video={video} />
      <SpeakerButton speaker={speaker} onToggle={onToggleSpeaker} />
      <Button variant="danger" label="Colgar" onPress={owner.end} />
    </View>
  );
}

/** Who the call is with and how it is going; the centre of an audio call. */
function CallIdentity(props: {
  name: string;
  avatarUrl?: string | null;
  label: string;
  ringing: boolean;
}) {
  const { name, avatarUrl, label, ringing } = props;
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={[styles.centre, { gap: spacing.md }]}>
      <View style={styles.avatar}>
        <RingingHalo active={ringing} />
        <Avatar name={name} uri={avatarUrl} size={AVATAR} />
      </View>
      <Text
        accessibilityRole="header"
        style={{
          color: colors.textStrong,
          fontSize: fontSize('display'),
          fontWeight: '800',
        }}>
        {name}
      </Text>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.textMuted }}>
        {label}
      </Text>
    </View>
  );
}

export type CallOverlayProps = ActionsProps & {
  visible: boolean;
  label: string;
  name: string;
  avatarUrl?: string | null;
  onMinimize: () => void;
};

/**
 * Full-screen private call. An incoming call covers whatever the user was
 * doing and cannot be minimised (it must be answered or rejected); any other
 * state can be sent back to the floating bar. Android's back button minimises
 * instead of hanging up, so leaving the screen never ends a call by accident.
 */
export function CallOverlay(props: CallOverlayProps) {
  const { visible, owner, state, label, name, avatarUrl, onMinimize } = props;
  const { colors, spacing } = useTheme();
  const ringing = state.call?.state === 'ringing';
  // A call answered on another device has no media here, so no video either.
  const video = useCallVideo(
    owner,
    state.selected && !state.incoming && state.media === 'connected',
  );
  const watching = Boolean(callVideoTiles(video.view, name).main);
  const error = state.error ?? callVideoError(video.view);
  const minimise = state.incoming ? undefined : onMinimize;
  return (
    <Modal
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={minimise ?? noop}>
      <SafeAreaView
        style={[
          styles.screen,
          { backgroundColor: colors.surface0, padding: spacing.xl },
        ]}>
        <View style={styles.top}>
          {minimise ? <LinkText label="Minimizar" onPress={minimise} /> : null}
        </View>
        <CallVideoStage video={video} name={name}>
          <CallIdentity
            name={name}
            avatarUrl={avatarUrl}
            label={label}
            ringing={ringing}
          />
        </CallVideoStage>
        {watching ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.textMuted, textAlign: 'center' }}>
            {name} · {label}
          </Text>
        ) : null}
        {error ? (
          <Text
            accessibilityLiveRegion="assertive"
            style={{ color: colors.danger, textAlign: 'center' }}>
            {error}
          </Text>
        ) : null}
        <Actions
          owner={owner}
          state={state}
          speaker={props.speaker}
          onToggleSpeaker={props.onToggleSpeaker}
          onAccept={props.onAccept}
          video={video}
        />
      </SafeAreaView>
    </Modal>
  );
}

const noop = () => undefined;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { minHeight: 32, alignItems: 'flex-end' },
  centre: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  avatar: { width: AVATAR, height: AVATAR },
  halo: {
    position: 'absolute',
    width: AVATAR,
    height: AVATAR,
    borderRadius: AVATAR * 0.34,
  },
});
