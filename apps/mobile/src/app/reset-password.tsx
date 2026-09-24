import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import { useEffect } from 'react';

import { parseRecoveryCredentials } from '@discordia/shared';

import { mobilePasswordRecovery } from '../core/mobilePasswordRecovery';
import {
  clearNativeRecoveryProof,
  readNativeRecoveryProof,
  rememberNativeRecoveryProof,
} from '../core/nativeRecoveryProof';
import { ResetPasswordScreen } from '../features/auth/PasswordRecoveryScreen';

export default function ResetPasswordRoute() {
  const url = Linking.useURL();
  const parsed = url ? parseRecoveryCredentials(url) : undefined;
  useEffect(() => {
    if (!parsed || !url) return;
    rememberNativeRecoveryProof(url);
    if (url.includes('#')) router.replace('/reset-password');
  }, [parsed?.resetId, parsed?.token, url]);

  return (
    <ResetPasswordScreen
      adapter={mobilePasswordRecovery}
      credentials={parsed ?? readNativeRecoveryProof()}
      onComplete={clearNativeRecoveryProof}
    />
  );
}
