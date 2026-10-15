import { router, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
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
} from '@discordia/shared';
import { mobileChannelMessagesAdapter } from '../../core/mobileChannelMessagesAdapter';
import { mobileUnreadAdapter } from '../../core/mobileUnreadAdapter';
import { mobileVoicePresenceAdapter } from '../../core/mobileVoicePresenceAdapter';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { mobileOwnershipTransfersAdapter } from '../../core/mobileOwnershipTransfersAdapter';
import { MobileBottomNavigation } from '../../components/ui/MobileBottomNavigation';
import { ChannelRoute, CreateServer, ServerDetails, ServerList } from './ServerViews';
import { styles } from './styles';

export function ServersScreen({
  user,
  profile,
  rolesAdapter,
  memberRolesAdapter,
  profileNamesReader,
  messagesAdapter = mobileChannelMessagesAdapter,
  unreadAdapter = mobileUnreadAdapter,
  voicePresenceAdapter = mobileVoicePresenceAdapter,
  ownershipTransfersAdapter = mobileOwnershipTransfersAdapter,
}: {
  user: AuthenticatedUser;
  profile: () => void;
  rolesAdapter?: RolesAdapter & RoleMembersAdapter;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  messagesAdapter?: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
}) {
  const { view, server, channel } = useLocalSearchParams<{
    view?: string;
    server?: string;
    channel?: string;
  }>();
  const viewingChannel = Boolean(server && channel);
  const back = () => router.replace('/home');
  const create = () => router.push({ pathname: '/home', params: { view: 'create' } });
  const open = (id: string) => router.push({ pathname: '/home', params: { server: id } });
  const openChannel = (channelId: string) =>
    router.push({ pathname: '/home', params: { server, channel: channelId } });
  const backToServer = () => router.replace({ pathname: '/home', params: { server } });
  const created = (item: ServerSummary) =>
    router.replace({ pathname: '/home', params: { server: item.id } });
  return (
    <SafeAreaView style={styles.safe}>
      {!viewingChannel && (
        <View style={styles.header}>
          <View style={styles.identity}>
            <Text style={styles.brand}>Discordia</Text>
            <Text style={styles.hint}>{user.displayName}</Text>
          </View>
        </View>
      )}
      <View style={styles.body}>
        {server && channel ? (
          <ChannelRoute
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
            key={server}
            id={server}
            back={back}
            openChannel={openChannel}
            rolesAdapter={rolesAdapter}
            memberRolesAdapter={memberRolesAdapter}
            profileNamesReader={profileNamesReader}
            unreadAdapter={unreadAdapter}
            voicePresenceAdapter={voicePresenceAdapter}
            refreshSession={mobileGatewaySession.refresh}
            ownershipTransfersAdapter={ownershipTransfersAdapter}
          />
        ) : (
          <ServerList create={create} open={open} unreadAdapter={unreadAdapter} />
        )}
      </View>
      <MobileBottomNavigation
        active="servers"
        navigate={destination => {
          if (destination === 'profile') profile();
          else back();
        }}
      />
    </SafeAreaView>
  );
}
