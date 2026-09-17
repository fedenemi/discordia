import { router, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { type AuthenticatedUser, type ServerDetail } from '@discordia/shared';
import { CreateServer, ServerDetails, ServerList } from './ServerViews';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

export function ServersScreen({
  user,
  logout,
}: {
  user: AuthenticatedUser;
  logout: () => void;
}) {
  const { view, server } = useLocalSearchParams<{ view?: string; server?: string }>();
  const back = () => router.replace('/home');
  const create = () => router.push({ pathname: '/home', params: { view: 'create' } });
  const open = (id: string) => router.push({ pathname: '/home', params: { server: id } });
  const created = (item: ServerDetail) =>
    router.replace({ pathname: '/home', params: { server: item.id } });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <View style={styles.identity}>
          <Text style={styles.brand}>Discordia</Text>
          <Text style={styles.hint}>{user.displayName}</Text>
        </View>
        <ServerButton title="Cerrar sesión" onPress={logout} />
      </View>
      <View style={styles.body}>
        {view === 'create' ? (
          <CreateServer cancel={back} created={created} />
        ) : server ? (
          <ServerDetails key={server} id={server} back={back} />
        ) : (
          <ServerList create={create} open={open} />
        )}
      </View>
      <View style={styles.bottom}>
        <ServerButton title="▦ Mis servidores" onPress={back} />
      </View>
    </SafeAreaView>
  );
}
