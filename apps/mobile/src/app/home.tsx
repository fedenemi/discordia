import { Redirect } from 'expo-router';
import { useAuthSession } from '@discordia/shared';
import { useMobileSessionLifecycle } from '../core/useMobileSessionLifecycle';
import { ServersScreen } from '../features/servers/ServersScreen';

export default function AuthenticatedHomeRoute() {
  const { user } = useAuthSession();
  const { logout, logoutBusy, logoutError } = useMobileSessionLifecycle();
  if (!user) return <Redirect href="/" />;
  return (
    <ServersScreen
      user={user}
      logout={() => void logout()}
      logoutBusy={logoutBusy}
      logoutError={logoutError}
    />
  );
}
