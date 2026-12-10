import {
  takeSessionResume,
  useAuthSession,
  useDirectMessages,
  type PlatformStatusReader,
  type PushNotificationTarget,
} from '@discordia/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon } from '../design/icons';
import { PressableScale } from '../design/primitives';
import { Text } from '../design/text';
import { useTheme } from '../design/theme';
import { OwnershipOfferBanner } from '../features/admin/OwnershipOfferBanner';
import type { PinSettingsProps } from '../features/auth/PinViews';
import { CallLayer } from '../features/calls/CallLayer';
import { DirectsTab } from '../features/directs/DirectsTab';
import { NotificationsTab } from '../features/notifications/NotificationsTab';
import { ProfileSheet } from '../features/profile/ProfileSheet';
import { ServersTab } from '../features/servers/ServersTab';
import { AccountTab } from '../features/settings/AccountTab';
import { StatusBanner } from '../features/status/StatusBanner';
import { usePushNavigation, usePushRegistration } from '../platform/push';
import {
  NavigationContext,
  TABS,
  type ChannelTarget,
  type TabId,
  type WorkspaceNavigation,
} from './navigation';
import { WorkspaceProviders } from './Providers';

export type WorkspaceProps = {
  onLogOut: () => void;
  readPlatformStatus: PlatformStatusReader;
  /** PIN management for this device; the user id is added from the session. */
  pin: Omit<PinSettingsProps, 'userId'>;
  /** Token of an invitation link the app was opened with. */
  invitationToken?: string;
};

function TabBar({
  current,
  onChange,
}: {
  current: TabId;
  onChange: (tab: TabId) => void;
}) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.tabBar,
        { backgroundColor: colors.surface0, borderTopColor: colors.border },
      ]}>
      {TABS.map(tab => {
        const selected = tab.id === current;
        const color = selected ? colors.accent : colors.textMuted;
        return (
          <PressableScale
            key={tab.id}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.id)}
            style={[styles.tab, { paddingVertical: spacing.sm }]}>
            <Icon name={tab.icon} size={22} color={color} />
            <Text
              numberOfLines={1}
              style={{
                color,
                fontSize: fontSize('caption'),
                fontWeight: selected ? '800' : '500',
              }}>
              {tab.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

/**
 * Tab, profile-sheet and channel-target state, plus the navigation object the
 * features use to reach each other. It lives below the providers because
 * opening a direct message needs the direct-message session.
 */
function useNavigationState() {
  const dm = useDirectMessages();
  const { select } = dm;
  const [tab, setTab] = useState<TabId>('servers');
  const [profile, setProfile] = useState<string>();
  const [target, setTarget] = useState<ChannelTarget>();
  const navigation = useMemo<WorkspaceNavigation>(
    () => ({
      openProfile: setProfile,
      openDirect(recipient) {
        select(recipient);
        setTab('messages');
      },
      openChannel(serverId, channelId) {
        setTarget(previous => ({
          serverId,
          channelId,
          nonce: (previous?.nonce ?? 0) + 1,
        }));
        setTab('servers');
      },
    }),
    [select],
  );
  // After an expired session, return to the channel that was open. It goes
  // through `openChannel` like a tapped notification, so a server the user has
  // since lost is refused with the same notice.
  const userId = useAuthSession().session?.identity.userId;
  useEffect(() => {
    const resume = userId ? takeSessionResume(userId) : undefined;
    if (resume) navigation.openChannel(resume.serverId, resume.channelId);
  }, [userId, navigation]);
  return { tab, setTab, profile, setProfile, target, navigation, dm };
}

type NavigationState = ReturnType<typeof useNavigationState>;

/** Register this device for push and open whatever a tapped notification names. */
function usePush({ navigation, dm, setTab }: NavigationState) {
  const { session } = useAuthSession();
  usePushRegistration(
    session ? `${session.identity.userId}:${session.identity.sessionId}` : undefined,
  );
  const conversations = dm.conversations;
  // A tap that launched the app arrives before the conversation list has
  // loaded; the tab opens at once and the conversation as soon as it is known.
  // A call notice opens the caller's conversation the same way: the incoming
  // call screen comes from the call session, which reconnects on its own and
  // shows the controls for as long as the call is still ringing.
  const awaited = useRef<string | undefined>(undefined);
  const open = useCallback(
    (push: PushNotificationTarget) => {
      if (push.kind === 'mention') {
        navigation.openChannel(push.serverId, push.channelId);
        return;
      }
      const known = conversations.find(item => item.id === push.conversationId);
      if (known) navigation.openDirect(known.recipient);
      else {
        awaited.current = push.conversationId;
        setTab('messages');
      }
    },
    [navigation, conversations, setTab],
  );
  useEffect(() => {
    const known = conversations.find(item => item.id === awaited.current);
    if (!known) return;
    awaited.current = undefined;
    navigation.openDirect(known.recipient);
  }, [conversations, navigation]);
  usePushNavigation(open);
}

function Body({ onLogOut, readPlatformStatus, pin, invitationToken }: WorkspaceProps) {
  const { colors } = useTheme();
  const state = useNavigationState();
  const { tab } = state;
  usePush(state);
  return (
    <NavigationContext.Provider value={state.navigation}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <StatusBanner reader={readPlatformStatus} />
        <OwnershipOfferBanner />
        <View style={[styles.fill, tab === 'servers' ? null : styles.hidden]}>
          <ServersTab
            active={tab === 'servers'}
            invitationToken={invitationToken}
            target={state.target}
          />
        </View>
        {tab === 'messages' ? <DirectsTab /> : null}
        {tab === 'notifications' ? <NotificationsTab /> : null}
        {tab === 'you' ? <AccountTab onLogOut={onLogOut} pin={pin} /> : null}
        <CallLayer />
        <TabBar current={tab} onChange={state.setTab} />
        <ProfileSheet
          userId={state.profile}
          onClose={() => state.setProfile(undefined)}
        />
      </SafeAreaView>
    </NavigationContext.Provider>
  );
}

/**
 * The signed-in frame for touch: four bottom tabs over the session providers.
 * The servers tab stays mounted while another tab is shown, so its selection,
 * drawer position and live subscriptions survive a visit elsewhere; the other
 * tabs mount on demand and read their state from session-wide owners.
 */
export function Workspace(props: WorkspaceProps) {
  return (
    <WorkspaceProviders>
      <Body {...props} />
    </WorkspaceProviders>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  tabBar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', gap: 2 },
});
