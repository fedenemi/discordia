import { MotionView } from '../../components/ui/MotionView';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { BackHandler, Platform, Text, View } from 'react-native';
import { ServerRail } from './ServerRail';
import { useRefreshAfterFirstFocus } from './useRefreshAfterFirstFocus';
import { useServerRail } from './useServerRail';
import { styles as railStyles } from './serverRail.styles';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useServerList,
  useServerUnreadSnapshots,
  type ProfileReader,
  type AuthenticatedUser,
  type ChannelMessagesAdapter,
  type ServerSummary,
  type UnreadAdapter,
  type VoicePresenceAdapter,
  type RolesAdapter,
  type RoleMembersAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
} from '@discordia/shared';
import { mobileChannelMessagesAdapter } from '../../core/mobileChannelMessagesAdapter';
import { mobileUnreadAdapter } from '../../core/mobileUnreadAdapter';
import { mobileVoicePresenceAdapter } from '../../core/mobileVoicePresenceAdapter';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { ChannelRoute, CreateServer, ServerDetails } from './ServerViews';
import { styles } from './styles';
import { useCallback, useEffect } from 'react';
import { DashboardReveal } from './DashboardReveal';
import { useRegistrationDashboardReveal } from '../auth/RegistrationDashboard';

export function ServersScreen({
  user,
  profileReader,
  profile,
  rolesAdapter,
  memberRolesAdapter,
  profileNamesReader,
  messagesAdapter = mobileChannelMessagesAdapter,
  unreadAdapter = mobileUnreadAdapter,
  voicePresenceAdapter = mobileVoicePresenceAdapter,
}: {
  user: AuthenticatedUser;
  profileReader?: ProfileReader;
  profile: () => void;
  rolesAdapter?: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  messagesAdapter?: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
}) {
  const insets = useSafeAreaInsets();
  const { view, server, channel } = useLocalSearchParams<{
    view?: string;
    server?: string;
    channel?: string;
  }>();
  const viewingChannel = Boolean(server && channel);
  const list = useServerList(mobileServersAdapter);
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
            rail.expanded && Platform.OS === 'android' && Number(Platform.Version) >= 31
              ? { filter: [{ blur: 6 }] }
              : undefined,
          ]}
          pointerEvents={rail.expanded ? 'none' : 'auto'}
          importantForAccessibility={rail.expanded ? 'no-hide-descendants' : 'auto'}>
          {!viewingChannel && (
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
            {server && channel ? (
              <ChannelRoute
                topInset={insets.top}
                key={`${server}/${channel}`}
                serverId={server}
                channelId={channel}
                messagesAdapter={messagesAdapter}
                unreadAdapter={unreadAdapter}
                back={backToServer}
              />
            ) : view === 'create' ? (
              <CreateServer cancel={back} created={created} />
            ) : server ? (
              <ServerDetails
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
              />
            ) : (
              <View style={styles.content}>
                <DashboardReveal stage={260} ordinaryEntrance>
                  <Text accessibilityRole="header" style={styles.subtitle}>
                    Empezá a conversar
                  </Text>
                </DashboardReveal>
                <DashboardReveal stage={420} ordinaryEntrance>
                  <Text style={styles.text}>
                    Elegí un servidor en la barra lateral para empezar a chatear.
                  </Text>
                  <Text style={styles.hint}>
                    Para crear uno, usá el botón + de la barra lateral.
                  </Text>
                </DashboardReveal>
              </View>
            )}
          </MotionView>
        </View>
        <ServerRail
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
      </View>
    </SafeAreaView>
  );
}
