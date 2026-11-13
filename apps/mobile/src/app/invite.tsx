import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import { useEffect } from 'react';

import {
  parseInvitationToken,
  useAuthSession,
  useServerMetadataSession,
} from '@discordia/shared';

import { mobileInvitationRedemption } from '../core/mobileInvitationRedemption';
import {
  clearNativeInvitation,
  readNativeInvitation,
  rememberNativeInvitation,
} from '../core/nativeInvitation';
import { JoinInvitationScreen } from '../features/servers/JoinInvitationScreen';

export default function InviteRoute() {
  const url = Linking.useLinkingURL();
  const { user, session } = useAuthSession();
  const { coordinator } = useServerMetadataSession();
  const hasFragment = Boolean(url?.includes('#'));
  const parsed = hasFragment && url ? parseInvitationToken(url) : undefined;
  const token = hasFragment ? parsed : readNativeInvitation();
  const loginKey =
    user && session
      ? `${session.identity.userId}:${session.identity.sessionId}`
      : undefined;

  useEffect(() => {
    if (!hasFragment || !url) return;
    rememberNativeInvitation(url);
    // Router replacement remounts this screen. Remove the initial link first
    // so Expo cannot restore the bearer to the visible route or process it twice.
    Linking.clearInitialURL();
    router.replace('/invite');
  }, [hasFragment, url]);

  function cancel() {
    clearNativeInvitation();
    router.replace(user ? '/home' : '/');
  }

  return (
    <JoinInvitationScreen
      token={token}
      loginKey={loginKey}
      redeem={mobileInvitationRedemption}
      onJoined={serverId => {
        // Reauthorize withdrawn metadata only after a confirmed current-login join.
        coordinator?.retry(serverId);
        clearNativeInvitation();
        router.replace({ pathname: '/home', params: { server: serverId } });
      }}
      onCancel={cancel}
      onLogin={() => router.replace('/')}
      onSessionExpired={() => {
        clearNativeInvitation();
        router.replace('/');
      }}
      onRegister={() => router.push('/register')}
    />
  );
}
