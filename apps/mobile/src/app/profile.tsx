import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useAuthSession } from '@discordia/shared';
import { pickMobileProfileAvatar } from '../core/mobileProfileImagePicker';
import { mobileProfileReader } from '../core/mobileProfileReader';
import { mobileProfileUpdater } from '../core/mobileProfileUpdater';
import { mobileTwoFactorAdapter } from '../core/mobileTwoFactorAdapter';
import { useMobileSessionLifecycle } from '../core/useMobileSessionLifecycle';
import { ProfileScreen } from '../features/profile/ProfileScreen';

export default function AuthenticatedProfileRoute() {
  const { session, user } = useAuthSession();
  const { edit, server } = useLocalSearchParams<{ edit?: string; server?: string }>();
  const { logout, logoutBusy, logoutError } = useMobileSessionLifecycle();
  if (!user) return <Redirect href="/" />;
  return (
    <ProfileScreen
      initialEditing={edit === '1'}
      back={() => router.dismissTo({ pathname: '/home', params: { server } })}
      logout={() => void logout()}
      logoutBusy={logoutBusy}
      logoutError={logoutError}
      configurePin={() => router.push('/pin')}
      sessionKey={
        session ? `${session.identity.userId}:${session.identity.sessionId}` : undefined
      }
      twoFactorAdapter={mobileTwoFactorAdapter}
      reader={mobileProfileReader}
      updater={mobileProfileUpdater}
      pickAvatar={pickMobileProfileAvatar}
    />
  );
}
