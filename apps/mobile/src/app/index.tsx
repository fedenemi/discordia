import { Redirect } from 'expo-router';

import { useAuthSession } from '@discordia/shared';

import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { destinationAfterAuthentication } from '../core/nativeInvitation';
import { AuthScreen } from '../features/auth/AuthScreen';

export default function LoginRoute() {
  const { user } = useAuthSession();
  if (user) return <Redirect href={destinationAfterAuthentication()} />;
  return (
    <AuthScreen
      clearPinCredential={mobileGatewaySession.clearPinCredential}
      login={mobileGatewaySession.login}
      loginWithPin={mobileGatewaySession.loginWithPin}
      readPinAccount={mobileGatewaySession.readPinAccount}
    />
  );
}
