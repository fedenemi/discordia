import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import { useEffect, useMemo } from 'react';

import { parseRecoveryCredentials } from '@discordia/shared';

import { mobilePasswordRecovery } from '../core/mobilePasswordRecovery';
import {
  clearNativeRecoveryProof,
  readNativeRecoveryProof,
  rememberNativeRecoveryProof,
} from '../core/nativeRecoveryProof';
import { ResetPasswordScreen } from '../features/auth/PasswordRecoveryScreen';

export default function ResetPasswordRoute() {
  const url = Linking.useLinkingURL();
  const parsed = useMemo(() => (url ? parseRecoveryCredentials(url) : undefined), [url]);
  useEffect(() => {
    if (!parsed || !url) return;
    rememberNativeRecoveryProof(url);
    // Router replacement remounts this route; clear Expo's cached link first so
    // the old fragment cannot trigger another replacement or reappear after reset.
    Linking.clearInitialURL();
    if (url.includes('#')) router.replace('/reset-password');
  }, [parsed, url]);

  return (
    <ResetPasswordScreen
      adapter={mobilePasswordRecovery}
      credentials={parsed ?? readNativeRecoveryProof()}
      onComplete={clearNativeRecoveryProof}
    />
  );
}
