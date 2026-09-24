import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import { useEffect, useMemo } from 'react';

import { parseRecoveryCredentials } from '@discordia/shared';

import { mobilePasswordRecovery } from '../core/mobilePasswordRecovery';
import { ResetPasswordScreen } from '../features/auth/PasswordRecoveryScreen';

export default function ResetPasswordRoute() {
  const url = Linking.useURL();
  const parsed = useMemo(() => (url ? parseRecoveryCredentials(url) : undefined), [url]);
  useEffect(() => {
    if (!parsed) return;
    if (url?.includes('#')) router.replace('/reset-password');
  }, [parsed, url]);

  return <ResetPasswordScreen adapter={mobilePasswordRecovery} credentials={parsed} />;
}
