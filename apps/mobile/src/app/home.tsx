import { Redirect, router } from 'expo-router';
import { useAuthSession } from '@discordia/shared';
import { ServersScreen } from '../features/servers/ServersScreen';

export default function AuthenticatedHomeRoute() {
  const { user, logOut } = useAuthSession();
  if (!user) return <Redirect href="/" />;
  function logout() {
    logOut();
    router.replace('/');
  }
  return <ServersScreen user={user} logout={logout} />;
}
