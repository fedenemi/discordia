import { Redirect, router } from 'expo-router';

import { useAuthSession } from '@discordia/shared';

import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { PinSetupScreen } from '../features/auth/PinSetupScreen';

export default function PinSetupRoute() {
  const { user } = useAuthSession();
  if (!user) return <Redirect href="/" />;
  return (
    <PinSetupScreen back={() => router.back()} enroll={mobileGatewaySession.enrollPin} />
  );
}
