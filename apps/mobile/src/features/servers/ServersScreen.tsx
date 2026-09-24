import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  mockChannelMessagesAdapter,
  type AuthenticatedUser,
  type ChannelMessagesAdapter,
  type ServerDetail,
} from '@discordia/shared';
import { ChannelRoute, CreateServer, ServerDetails, ServerList } from './ServerViews';
import { styles } from './styles';

export function ServersScreen({
  user,
  profile,
  logout,
  logoutBusy,
  logoutError,
  messagesAdapter = mockChannelMessagesAdapter,
}: {
  user: AuthenticatedUser;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  messagesAdapter?: ChannelMessagesAdapter;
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
      {!(server && channel) && (
        <View style={styles.header}>
          <View style={styles.identity}>
            <Text style={styles.brand}>Discordia</Text>
            <Text style={styles.hint} numberOfLines={1}>
              {user.displayName}
            </Text>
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
            back={backToServer}
          />
        ) : view === 'create' ? (
          <CreateServer cancel={back} created={created} />
        ) : server ? (
          <ServerDetails key={server} id={server} back={back} openChannel={openChannel} />
        ) : (
          <ServerList create={create} open={open} />
        )}
      </View>
      {!(server && channel) && (
        <View style={styles.bottomNav}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Mis servidores"
            accessibilityState={{ selected: !server && !view }}
            onPress={back}
            style={styles.navItem}>
            <Text style={styles.navIcon}>▦</Text>
            <Text style={styles.navText}>Servidores</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Mi perfil"
            onPress={profile}
            style={styles.navItem}>
            <Text style={styles.navIcon}>☺</Text>
            <Text style={styles.navText}>Perfil</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={logoutBusy ? 'Cerrando sesión…' : 'Cerrar sesión'}
            accessibilityState={{ disabled: logoutBusy }}
            disabled={logoutBusy}
            onPress={logout}
            style={styles.navItem}>
            <Text style={styles.navIcon}>↪</Text>
            <Text style={styles.navText}>{logoutBusy ? 'Cerrando…' : 'Salir'}</Text>
          </Pressable>
        </View>
      )}
      {logoutError && !(server && channel) ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {logoutError}
        </Text>
      ) : null}
    </SafeAreaView>
  );
}
