import { useCallback, useState } from 'react';
import { Redirect, useFocusEffect } from 'expo-router';

import { useAuthSession } from '@discordia/shared';

import { mobileGoogleLogin } from '../core/mobileGoogleLogin';
import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { destinationAfterAuthentication } from '../core/nativeInvitation';
import { AuthScreen } from '../features/auth/AuthScreen';

export default function LoginRoute() {
  const { user } = useAuthSession();
  const [active, setActive] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setActive(true);
      return () => setActive(false);
    }, []),
  );
  if (user) return <Redirect href={destinationAfterAuthentication()} />;
  return (
    <AuthScreen
      login={mobileGatewaySession.login}
      googleLogin={mobileGoogleLogin}
      active={active}
    />
  );
}
