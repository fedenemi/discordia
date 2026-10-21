import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import type {
  GoogleLoginHandler,
  LoginHandler,
  PinAccountReference,
  PinLoginHandler,
} from '@discordia/shared';

import { theme } from '../../components/ui/theme';
import { destinationAfterAuthentication } from '../../core/nativeInvitation';
import { AuthLayout } from './components/AuthLayout';
import { PasswordLoginPanel } from './PasswordLoginPanel';
import { PinLoginPanel } from './PinLoginPanel';

type AuthScreenProps = Readonly<{
  active?: boolean;
  clearPinCredential?: () => Promise<void>;
  googleLogin?: GoogleLoginHandler;
  login: LoginHandler;
  loginWithPin?: PinLoginHandler;
  readPinAccount?: () => Promise<PinAccountReference | undefined>;
}>;

export function AuthScreen({
  active = true,
  clearPinCredential,
  googleLogin,
  login,
  loginWithPin,
  readPinAccount,
}: AuthScreenProps) {
  const [pinAccount, setPinAccount] = useState<PinAccountReference>();
  const [pinStorageError, setPinStorageError] = useState('');
  const [pinReady, setPinReady] = useState(!readPinAccount);
  const [mode, setMode] = useState<'password' | 'pin'>('password');

  useEffect(() => {
    if (!readPinAccount || !loginWithPin) return;
    let current = true;
    void readPinAccount()
      .then(account => {
        if (!current) return;
        setPinAccount(account);
        if (account) setMode('pin');
      })
      .catch(() => {
        if (current) {
          setPinStorageError(
            'No pudimos acceder a la vinculación segura. Ingresá con correo y contraseña.',
          );
        }
      })
      .finally(() => {
        if (current) setPinReady(true);
      });
    return () => {
      current = false;
    };
  }, [loginWithPin, readPinAccount]);

  const authenticated = () => router.replace(destinationAfterAuthentication());
  if (!pinReady) return <PinAvailabilityPending />;
  if (mode === 'pin' && pinAccount && loginWithPin) {
    return (
      <PinLoginPanel
        account={pinAccount}
        clearCredential={clearPinCredential}
        login={loginWithPin}
        onAuthenticated={authenticated}
        onForgotten={() => {
          setPinAccount(undefined);
          setMode('password');
        }}
        onStorageError={message => {
          setPinStorageError(message);
          setMode('password');
        }}
        usePassword={() => setMode('password')}
      />
    );
  }
  return (
    <PasswordLoginPanel
      active={active}
      googleLogin={googleLogin}
      login={login}
      onAuthenticated={authenticated}
      pinAccount={pinAccount}
      pinStorageError={pinStorageError}
      usePin={() => setMode('pin')}
    />
  );
}

function PinAvailabilityPending() {
  return (
    <AuthLayout subtitle="Preparando el acceso seguro…" title="Tu gente te espera.">
      <View accessibilityLiveRegion="polite" style={styles.pinLoading}>
        <ActivityIndicator color="#ABA8FF" />
        <Text style={styles.loadingText}>Buscando acceso por PIN…</Text>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  pinLoading: {
    alignItems: 'center',
    gap: 12,
    minHeight: 96,
  },
  loadingText: {
    color: theme.colors.muted,
    fontSize: 15,
  },
});
