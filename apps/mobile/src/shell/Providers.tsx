import {
  ActionToastProvider,
  DirectMessagesProvider,
  LiveGatewayProvider,
  LiveProfileRefresh,
  NotificationSessionProvider,
  OwnershipTransferOffersProvider,
  PresenceProvider,
  PrivateCallsProvider,
  VoiceRoomProvider,
  type PrivateCallSession,
  UserBlocksProvider,
  type DirectSession,
  type PresenceSession,
  ServerMetadataSessionProvider,
  useActionToastExpiry,
  useActionToasts,
  useNotificationSession,
} from '@discordia/shared';
import { useEffect, type ReactNode } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PressableScale } from '../design/primitives';
import { Text } from '../design/text';
import { useTheme } from '../design/theme';
import {
  directAdapter,
  liveGateway,
  ownershipTransfersAdapter,
  presenceAdapter,
  privateCallOptions,
  readProfileSummaries,
  serversAdapter,
  unreadAdapter,
  unreadLiveAdapter,
  userBlocksAdapter,
  voiceRoomOptions,
} from '../platform/services';
import { stopCamera } from '../features/calls/callVideoModel';
import { LiveConnectionBanner } from '../features/live/LiveConnectionBanner';
import { audioSurvivesHidden } from '../platform/audioSession';
import { onHostHidden } from '../platform/voiceVisibility';

/** New-activity notices are only useful while the app is on screen. */
const canAlert = () => AppState.currentState === 'active';

/**
 * Tell the unread session when the app leaves and returns to the foreground.
 * Android keeps sockets of a backgrounded app only briefly, so the session is
 * suspended on background and resumed (with a fresh baseline) on return.
 */
function NotificationLifecycle() {
  const { suspend, resume, focus } = useNotificationSession();
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        resume();
        focus();
      } else {
        suspend();
      }
    });
    return () => subscription.remove();
  }, [focus, resume, suspend]);
  return null;
}

/**
 * The first queued notice, above the tab bar. Successes leave on their own
 * (timed by the shared provider); an error stays until it is tapped, so a
 * failure is never missed because the user was looking elsewhere.
 */
function ToastHost() {
  const { colors, radius, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const toasts = useActionToasts();
  useActionToastExpiry();
  const toast = toasts?.items[0];
  if (!toast) return null;
  const error = toast.tone === 'error';
  return (
    <Animated.View
      key={toast.id}
      entering={FadeInDown.springify()}
      exiting={FadeOutDown}
      pointerEvents="box-none"
      style={[
        styles.host,
        { bottom: insets.bottom + 64, paddingHorizontal: spacing.md },
      ]}>
      <PressableScale
        accessibilityRole="alert"
        accessibilityLabel={`${toast.message}. Tocá para cerrar.`}
        onPress={() => toasts.dismiss(toast.id)}
        style={{
          padding: spacing.md,
          borderRadius: radius.md,
          backgroundColor: colors.surface3,
          borderLeftWidth: 3,
          borderLeftColor: error ? colors.danger : colors.success,
        }}>
        <Text style={{ color: colors.textStrong }}>{toast.message}</Text>
      </PressableScale>
    </Animated.View>
  );
}

type Lifecycle = Readonly<{ suspend(): void; resume(): void }>;

/** Suspend an owner in the background and resume it on return. */
function bindAppState(owner: Lifecycle, onActive?: (active: boolean) => void) {
  const subscription = AppState.addEventListener('change', state => {
    const active = state === 'active';
    onActive?.(active);
    if (active) owner.resume();
    else owner.suspend();
  });
  return () => subscription.remove();
}

/**
 * Presence follows the app: foreground state drives the lease, and touches
 * (reported through `PresenceActivity`) keep the user "online" instead of
 * "idle". Module-level so the provider sees one stable callback.
 */
let reportActivity: () => void = () => undefined;
function bindPresence(owner: PresenceSession) {
  owner.setForeground(AppState.currentState === 'active');
  reportActivity = owner.recordActivity;
  const unbind = bindAppState(owner, owner.setForeground);
  return () => {
    reportActivity = () => undefined;
    unbind();
  };
}

/** Direct messages keep their socket only while the app is on screen. */
function bindDirect(owner: DirectSession) {
  return bindAppState(owner);
}

/**
 * Private calls listen for the whole login, but only while the app is visible:
 * a hidden Android app keeps neither its socket nor its microphone reliably.
 * The exception is a call in progress with the foreground audio session held,
 * which goes on; a room's session does not cover the calls socket, so an
 * incoming call never rings unseen. Hiding is taken from the native visibility
 * signal rather than AppState, so the microphone permission dialog (which
 * pauses the activity) does not hang up the call it was opened for.
 */
function bindCalls(owner: PrivateCallSession) {
  // Mounting only subscribes; `resume` is what opens the call socket.
  if (AppState.currentState === 'active') owner.resume();
  const unbindHidden = onHostHidden(reason => {
    if (!audioSurvivesHidden('call', reason)) return owner.suspend();
    // A call that goes on in the background loses its camera.
    stopCamera(owner.video());
  });
  const subscription = AppState.addEventListener('change', state => {
    if (state === 'active') owner.resume();
  });
  return () => {
    unbindHidden();
    subscription.remove();
  };
}

/**
 * Observes touches anywhere in the workspace without taking them: the capture
 * handler returns false, so children still receive the gesture.
 */
function PresenceActivity({ children }: { children: ReactNode }) {
  return (
    <View
      style={styles.fill}
      onStartShouldSetResponderCapture={() => {
        reportActivity();
        return false;
      }}>
      {children}
    </View>
  );
}

/**
 * Session-scoped owners for the signed-in workspace, in dependency order:
 * toasts (used by everything below), the session socket, server metadata, unread activity,
 * ownership offers, then
 * blocks, presence, direct messages, the voice room and private calls. They mount with the workspace and
 * unmount on logout, which closes their sockets and drops every cached item of
 * the previous account.
 */
export function WorkspaceProviders({ children }: { children: ReactNode }) {
  return (
    <ActionToastProvider>
      <LiveGatewayProvider gateway={liveGateway}>
        <LiveProfileRefresh />
        <LiveConnectionBanner />
        <ServerMetadataSessionProvider adapter={serversAdapter}>
          <NotificationSessionProvider
            adapter={unreadAdapter}
            liveAdapter={unreadLiveAdapter}
            canAlert={canAlert}>
            <NotificationLifecycle />
            <OwnershipTransferOffersProvider adapter={ownershipTransfersAdapter}>
              <UserBlocksProvider adapter={userBlocksAdapter}>
                <PresenceProvider adapter={presenceAdapter} bindLifecycle={bindPresence}>
                  <DirectMessagesProvider
                    adapter={directAdapter}
                    names={readProfileSummaries}
                    bindLifecycle={bindDirect}>
                    <VoiceRoomProvider options={voiceRoomOptions}>
                      <PrivateCallsProvider
                        options={privateCallOptions}
                        bindLifecycle={bindCalls}>
                        <PresenceActivity>{children}</PresenceActivity>
                      </PrivateCallsProvider>
                    </VoiceRoomProvider>
                  </DirectMessagesProvider>
                </PresenceProvider>
              </UserBlocksProvider>
            </OwnershipTransferOffersProvider>
            <ToastHost />
          </NotificationSessionProvider>
        </ServerMetadataSessionProvider>
      </LiveGatewayProvider>
    </ActionToastProvider>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0 },
  fill: { flex: 1 },
});
