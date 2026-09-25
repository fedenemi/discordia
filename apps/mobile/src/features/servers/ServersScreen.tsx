import { router, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  type AuthenticatedUser,
  type ChannelMessagesAdapter,
  type ServerDetail,
  type UnreadAdapter,
} from '@discordia/shared';
import { mobileChannelMessagesAdapter } from '../../core/mobileChannelMessagesAdapter';
import { mobileUnreadAdapter } from '../../core/mobileUnreadAdapter';
import { ChannelRoute, CreateServer, ServerDetails, ServerList } from './ServerViews';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

export function ServersScreen({
  user,
  profile,
  logout,
  logoutBusy,
  logoutError,
  messagesAdapter = mobileChannelMessagesAdapter,
  unreadAdapter = mobileUnreadAdapter,
}: {
  user: AuthenticatedUser;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  messagesAdapter?: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
}) {
  const { view, server, channel } = useLocalSearchParams<{
    view?: string;
    server?: string;
    channel?: string;
  }>();
  const back = () => router.replace('/home');
  const create = () => router.push({ pathname: '/home', params: { view: 'create' } });
  const open = (id: string) => router.push({ pathname: '/home', params: { server: id } });
  const openChannel = (channelId: string) =>
    router.push({ pathname: '/home', params: { server, channel: channelId } });
  const backToServer = () => router.replace({ pathname: '/home', params: { server } });
  const created = (item: ServerDetail) =>
    router.replace({ pathname: '/home', params: { server: item.id } });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <View style={styles.identity}>
          <Text style={styles.brand}>Discordia</Text>
          <Text style={styles.hint}>{user.displayName}</Text>
        </View>
        <View style={styles.headerActions}>
          <ServerButton title="Mi perfil" onPress={profile} />
          <ServerButton
            disabled={logoutBusy}
            title={logoutBusy ? 'Cerrando sesión…' : 'Cerrar sesión'}
            onPress={logout}
          />
          {logoutError ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {logoutError}
            </Text>
          ) : null}
        </View>
      </View>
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
            unreadAdapter={unreadAdapter}
          />
        ) : (
          <ServerList create={create} open={open} unreadAdapter={unreadAdapter} />
        )}
      </View>
    </SafeAreaView>
  );
}
