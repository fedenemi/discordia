import {
  parseInvitationToken,
  parseRecoveryCredentials,
  SESSION_EXPIRED_NOTICE,
  useAuthSession,
  useSessionExpired,
  useSessionRestoration,
  type PinAccountReference,
} from '@discordia/shared';
import { useURL } from 'expo-linking';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { Button } from '../design/primitives';
import { Text } from '../design/text';
import { useTheme } from '../design/theme';
import { AuthScreen, type AuthServices } from '../features/auth/AuthScreen';
import { canSelectGateway } from '../platform/gatewayEnvironment';
import {
  gatewaySession,
  googleLogin,
  logOut,
  readPlatformStatus,
  recovery,
} from '../platform/session';
import { forgetPushDevice } from '../platform/push';
import { Workspace } from '../shell/Workspace';

const authServices: AuthServices = {
  login: gatewaySession.login,
  register: gatewaySession.register,
  loginWithPin: gatewaySession.loginWithPin,
  recovery,
  googleLogin,
};

const pin = {
  readAccount: gatewaySession.readPinAccount,
  enroll: gatewaySession.enrollPin,
  remove: gatewaySession.clearPinCredential,
};

function Centered({ children }: { children: React.ReactNode }) {
  const { colors, spacing } = useTheme();
  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.md,
        padding: spacing.xl,
        backgroundColor: colors.surface0,
      }}>
      {children}
    </View>
  );
}

/**
 * The account linked to this device's PIN, re-read whenever the session ends so
 * a PIN configured during the last session is offered on the next sign-in.
 * `undefined` while unknown; `null` when there is none.
 */
function usePinAccount(signedIn: boolean) {
  const [account, setAccount] = useState<PinAccountReference | null>();
  useEffect(() => {
    if (signedIn) return;
    let current = true;
    gatewaySession
      .readPinAccount()
      .then(found => current && setAccount(found ?? null))
      .catch(() => current && setAccount(null));
    return () => {
      current = false;
    };
  }, [signedIn]);
  return account;
}

/**
 * Entry route. Protected content stays closed until the saved login has been
 * checked once. "Unavailable" means the check could not be completed (no
 * network, server down): the stored credential is kept and the user may retry,
 * instead of being sent to sign-in as if the login had been rejected.
 *
 * The workspace opens only once the signed-in user is known, not as soon as a
 * session exists: a sign-in publishes its session before it has finished, and
 * unmounting the sign-in view at that point cancels the attempt, which the
 * shared session owner answers by discarding the new session.
 *
 * A session that ends while the workspace is open is different from a cold
 * start: the access screens then say that it expired, and the workspace returns
 * to the channel that was open once the same user is back (`shell/Workspace`).
 */
export default function Home() {
  const { colors } = useTheme();
  const { session, user } = useAuthSession();
  const signedIn = Boolean(session && user);
  const expired = useSessionExpired();
  const restoration = useSessionRestoration(gatewaySession.restore);
  const [showPasswordFirst, setShowPasswordFirst] = useState(false);
  const pinAccount = usePinAccount(signedIn);
  const url = useURL();
  const resetCredentials = url ? parseRecoveryCredentials(url) : undefined;

  if (signedIn) {
    return (
      <Workspace
        onLogOut={() => void forgetPushDevice().then(logOut)}
        readPlatformStatus={readPlatformStatus}
        pin={pin}
        invitationToken={url ? parseInvitationToken(url) : undefined}
      />
    );
  }
  if (restoration.status === 'unavailable' && !resetCredentials && !showPasswordFirst) {
    return (
      <Centered>
        <Text style={{ color: colors.text, textAlign: 'center' }}>
          No pudimos comprobar tu sesión. Revisá tu conexión.
        </Text>
        <Button label="Reintentar" onPress={restoration.retry} />
        {canSelectGateway ? (
          <Button
            variant="ghost"
            label="Ir a iniciar sesión"
            onPress={() => setShowPasswordFirst(true)}
          />
        ) : null}
      </Centered>
    );
  }
  if (restoration.status === 'restoring' || pinAccount === undefined) {
    return (
      <Centered>
        <ActivityIndicator color={colors.accent} />
        <Text style={{ color: colors.textMuted }}>Conectando…</Text>
      </Centered>
    );
  }
  return (
    <AuthScreen
      // A link opened while the screen is visible must switch to the reset view.
      key={resetCredentials ? 'reset' : 'auth'}
      services={authServices}
      pinAccount={pinAccount ?? undefined}
      notice={expired ? SESSION_EXPIRED_NOTICE : undefined}
      resetCredentials={resetCredentials}
      showPasswordFirst={showPasswordFirst}
    />
  );
}
