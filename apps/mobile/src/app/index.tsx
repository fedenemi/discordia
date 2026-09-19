import { Redirect } from 'expo-router';

import { useAuthSession } from '@discordia/shared';

import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { AuthScreen } from '../features/auth/AuthScreen';

export default function LoginRoute() {
  const { user } = useAuthSession();
  if (user) return <Redirect href="/home" />;
  return <AuthScreen login={mobileGatewaySession.login} />;
}
