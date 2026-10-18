import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useAuthSession } from '@discordia/shared';
import { useMobileSessionLifecycle } from '../core/useMobileSessionLifecycle';
import { mobileProfileReader } from '../core/mobileProfileReader';
import { ServersScreen } from '../features/servers/ServersScreen';

export default function AuthenticatedHomeRoute() {
  const { user, session } = useAuthSession();
  const { server } = useLocalSearchParams<{ server?: string }>();
  useMobileSessionLifecycle();
  if (!user) return <Redirect href="/" />;
  return (
    <ServersScreen
      key={
        session ? `${session.identity.userId}:${session.identity.sessionId}` : user.email
      }
      user={user}
      profileReader={mobileProfileReader}
      profile={() => router.push({ pathname: '/profile', params: { edit: '1', server } })}
    />
  );
}
