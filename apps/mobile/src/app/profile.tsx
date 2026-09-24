import { Redirect, router } from 'expo-router';
import { useAuthSession } from '@discordia/shared';
import { pickMobileProfileAvatar } from '../core/mobileProfileImagePicker';
import { mobileProfileReader } from '../core/mobileProfileReader';
import { mobileProfileUpdater } from '../core/mobileProfileUpdater';
import { useMobileSessionLifecycle } from '../core/useMobileSessionLifecycle';
import { ProfileScreen } from '../features/profile/ProfileScreen';

export default function AuthenticatedProfileRoute() {
  const { user } = useAuthSession();
  const { logout, logoutBusy, logoutError } = useMobileSessionLifecycle();
  if (!user) return <Redirect href="/" />;
  return (
    <ProfileScreen
      back={() => router.replace('/home')}
      logout={() => void logout()}
      logoutBusy={logoutBusy}
      logoutError={logoutError}
      reader={mobileProfileReader}
      updater={mobileProfileUpdater}
      pickAvatar={pickMobileProfileAvatar}
    />
  );
}
