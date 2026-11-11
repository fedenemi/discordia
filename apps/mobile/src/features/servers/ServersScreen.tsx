import { ConnectedDirectMessages } from '../directMessages/DirectSession';
import { ConnectedNotificationCenter } from '../notifications/ConnectedNotificationCenter';
import { mobileMessageSearchReader } from '../../core/mobileMessageSearch';
import { MobileBottomNavigation } from '../../components/ui/MobileBottomNavigation';
import { usePortraitLayout } from '../../components/ui/usePortraitLayout';
import { MotionView } from '../../components/ui/MotionView';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { BackHandler, Platform, Text, View, useWindowDimensions } from 'react-native';
import { ServerRail } from './ServerRail';
import { useRefreshAfterFirstFocus } from './useRefreshAfterFirstFocus';
import { useServerRail } from './useServerRail';
import { styles as railStyles } from './serverRail.styles';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useServerList,
  useRetiredServerIds,
  useServerUnreadSnapshots,
  useOptionalNotificationSession,
  useOwnProfile,
  type ProfileReader,
  type ProfileSummariesReader,
  type AuthenticatedUser,
  type ChannelMessagesAdapter,
  type ServerSummary,
  type UnreadAdapter,
  type VoicePresenceAdapter,
  type RolesAdapter,
  type RoleMembersAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type OwnershipTransfersAdapter,
  type MessageSearchReader,
} from '@discordia/shared';
import { mobileProfileReader } from '../../core/mobileProfileReader';
import { mobileChannelMessagesAdapter } from '../../core/mobileChannelMessagesAdapter';
import { mobileUnreadAdapter } from '../../core/mobileUnreadAdapter';
import { mobileVoicePresenceAdapter } from '../../core/mobileVoicePresenceAdapter';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { mobileOwnershipTransfersAdapter } from '../../core/mobileOwnershipTransfersAdapter';
import { ChannelRoute, CreateServer, ServerDetails } from './ServerViews';
import { styles } from './styles';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DashboardReveal } from './DashboardReveal';
import { useRegistrationDashboardReveal } from '../auth/RegistrationDashboard';

export function ServersScreen({
  user,
  profileReader,
  profile,
  rolesAdapter,
  memberRolesAdapter,
  profileNamesReader,
  profileSummariesReader,
  messagesAdapter = mobileChannelMessagesAdapter,
  messageSearchReader = mobileMessageSearchReader,
  unreadAdapter = mobileUnreadAdapter,
  voicePresenceAdapter = mobileVoicePresenceAdapter,
  ownershipTransfersAdapter = mobileOwnershipTransfersAdapter,
}: {
  user: AuthenticatedUser;
  profileReader?: ProfileReader;
  profile: () => void;
  rolesAdapter?: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  messagesAdapter?: ChannelMessagesAdapter;
  messageSearchReader?: MessageSearchReader;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
}) {
  const ownProfile = useOwnProfile(profileReader ?? mobileProfileReader);
  const ownAvatarUrl =
    ownProfile.state.status === 'ready' ? ownProfile.state.profile.avatarUrl : undefined;
  const insets = useSafeAreaInsets();
  const portrait = usePortraitLayout();
  const railWidth = portrait ? 88 : 64;
  const viewportWidth = useWindowDimensions().width;
  const compact = !portrait && viewportWidth < 600;
  const {
    view,
    server: requestedServer,
    channel,
  } = useLocalSearchParams<{
    view?: string;
    server?: string;
    channel?: string;
  }>();
  const retired = useRetiredServerIds();
  const server =
    requestedServer && !retired.has(requestedServer) ? requestedServer : undefined;
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (requestedServer && retired.has(requestedServer))
        router.replace({
          pathname: '/home',
          params: {
            server: undefined,
            channel: undefined,
            view: undefined,
          },
        });
      return () => {
        focused.current = false;
      };
    }, [requestedServer, retired]),
  );
  const viewingChannel = Boolean(server && channel);
  const list = useServerList(mobileServersAdapter);
  const notifications = useOptionalNotificationSession();
  const [withdrawalNotice, setWithdrawalNotice] = useState('');
  const unavailable = (id: string, reason?: string) => {
    if (reason !== 'server_deleted') list.remove(id);
    notifications?.removeScopes([id]);
    if (focused.current && requestedServer === id)
      router.replace({
        pathname: '/home',
        params: {
          server: undefined,
          channel: undefined,
          view: undefined,
        },
      });
    setWithdrawalNotice(
      reason === 'server_deleted'
        ? 'Este servidor fue eliminado.'
        : 'Este servidor ya no está disponible.',
    );
  };
  const departed = () => {
    if (!server) return;
    list.remove(server);
    notifications?.removeScopes([server]);
    router.replace({
      pathname: '/home',
      params: { server: undefined, channel: undefined, view: undefined },
    });
  };
  useRefreshAfterFirstFocus(list.retry);
  const unread = useServerUnreadSnapshots(
    list.data.map(item => item.id),
    unreadAdapter,
  );
  const rail = useServerRail(`${view}/${server}/${channel}`);
  const { phase, cancel } = useRegistrationDashboardReveal();
  useEffect(() => {
    if (view || server || channel) cancel();
  }, [view, server, channel, cancel]);
  const back = () => {
    list.retry();
    router.replace({
      pathname: '/home',
      params: { server, view: undefined, channel: undefined },
    });
  };
  // Replace the initial prompt too, so Android Back cannot reveal it after the
  // first successful creation. Carry the server context through cancellation.
  const create = () =>
    router.replace({
      pathname: '/home',
      params: { view: 'create', server, channel: undefined },
    });
  useFocusEffect(
    useCallback(() => {
      if (view !== 'create' || rail.expanded) return;
      const listener = BackHandler.addEventListener('hardwareBackPress', () => {
        router.replace({
          pathname: '/home',
          params: { server, view: undefined, channel: undefined },
        });
        return true;
      });
      return () => listener.remove();
    }, [view, server, rail.expanded]),
  );
  const openChannel = (channelId: string) =>
    router.push({ pathname: '/home', params: { server, channel: channelId } });
  const backToServer = () => router.replace({ pathname: '/home', params: { server } });
  const created = (item: ServerSummary) => {
    list.retry();
    router.replace({ pathname: '/home', params: { server: item.id } });
  };
  return (
    <SafeAreaView style={styles.safe}>
      <View style={railStyles.workspace}>
        {/* Keep this native parent materialized when blur is removed in the same
            commit as reduced-motion navigation; Fabric must not reparent its list. */}
        <View
          collapsable={false}
          style={[
            railStyles.content,
            { marginLeft: railWidth },
            compact && { marginLeft: 0 },
            rail.expanded && Platform.OS === 'android' && Number(Platform.Version) >= 31
              ? { filter: [{ blur: 6 }] }
              : undefined,
          ]}
          pointerEvents={rail.expanded ? 'none' : 'auto'}
          importantForAccessibility={rail.expanded ? 'no-hide-descendants' : 'auto'}>
          {Boolean(withdrawalNotice) && (
            <Text accessibilityLiveRegion="polite" style={styles.text}>
              {withdrawalNotice}
            </Text>
          )}
          {!portrait && !server && view !== 'create' && (
            <DashboardReveal stage={0} style={styles.header}>
              <View style={styles.identity}>
                <Text style={styles.brand}>Discordia</Text>
                <Text style={styles.hint}>{user.displayName}</Text>
              </View>
            </DashboardReveal>
          )}
          <MotionView
            active={phase === 'idle'}
            style={styles.body}
            replayKey={`${view}/${server}/${channel}`}
            distance={viewingChannel ? 0 : 12}>
            {view === 'notifications' ? (
              <ConnectedNotificationCenter
                topInset={insets.top}
                navigationExpanded={rail.expanded}
              />
            ) : view === 'direct' ? (
              <ConnectedDirectMessages
                topInset={insets.top}
                navigationExpanded={rail.expanded}
                ownAvatarUrl={ownAvatarUrl}
              />
            ) : server && channel ? (
              <ChannelRoute
                unavailable={unavailable}
                topInset={insets.top}
                key={`${server}/${channel}`}
                serverId={server}
                channelId={channel}
                refreshSession={mobileGatewaySession.refresh}
                messagesAdapter={messagesAdapter}
                messageSearchReader={messageSearchReader}
                rolesAdapter={rolesAdapter}
                memberRolesAdapter={memberRolesAdapter}
                profileNamesReader={profileNamesReader}
                profileSummariesReader={profileSummariesReader}
                ownAvatarUrl={ownAvatarUrl}
                unreadAdapter={unreadAdapter}
                back={backToServer}
              />
            ) : server ? (
              <ServerDetails
                unavailable={unavailable}
                departed={departed}
                navigationExpanded={rail.expanded}
                key={server}
                id={server}
                back={rail.expand}
                openChannel={openChannel}
                rolesAdapter={rolesAdapter}
                memberRolesAdapter={memberRolesAdapter}
                profileNamesReader={profileNamesReader}
                unreadAdapter={unreadAdapter}
                voicePresenceAdapter={voicePresenceAdapter}
                refreshSession={mobileGatewaySession.refresh}
                ownershipTransfersAdapter={ownershipTransfersAdapter}
                messageSearchReader={messageSearchReader}
              />
            ) : (
              <View style={portrait ? styles.portraitWelcome : styles.content}>
                <View style={portrait && styles.portraitWelcomeCard}>
                  <DashboardReveal stage={260} ordinaryEntrance>
                    <Text accessibilityRole="header" style={styles.subtitle}>
                      Empezá a conversar
                    </Text>
                  </DashboardReveal>
                  <DashboardReveal stage={420} ordinaryEntrance>
                    <Text style={styles.text}>
                      Elegí un servidor para empezar a chatear.
                    </Text>
                    <Text style={styles.hint}>
                      {portrait
                        ? 'Usá + en la barra lateral para crear uno.'
                        : 'Abrí Servidores y usá + para crear uno.'}
                    </Text>
                  </DashboardReveal>
                </View>
              </View>
            )}
          </MotionView>
          {compact && (
            <MobileBottomNavigation
              active="servers"
              allowActivePress
              navigate={destination =>
                destination === 'servers' ? rail.expand() : profile()
              }
            />
          )}
        </View>
        {view === 'create' && <CreateServer cancel={back} created={created} />}
        {(!compact || rail.expanded) && (
          <ServerRail
            railWidth={railWidth}
            reader={profileReader}
            rail={rail}
            list={list}
            unread={unread}
            user={user}
            selected={server}
            open={id =>
              router.replace({
                pathname: '/home',
                params: { server: id, view: undefined, channel: undefined },
              })
            }
            create={create}
            profile={profile}
          />
        )}
      </View>
    </SafeAreaView>
  );
}
