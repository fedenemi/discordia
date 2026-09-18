import { router } from 'expo-router';
import { useEffect, useState } from 'react';

import { useAuthSession } from '@discordia/shared';

import { mobileGatewaySession } from './mobileGatewaySession';
import { sessionRefreshDelay } from './sessionTiming';

export function useMobileSessionLifecycle() {
  const { session } = useAuthSession();
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  useEffect(() => {
    if (!session) return;

    const timeout = setTimeout(() => {
      void mobileGatewaySession.refresh().catch(async () => {
        await mobileGatewaySession.clearLocal().catch(() => undefined);
        router.replace('/');
      });
    }, sessionRefreshDelay(session.accessTokenExpiresAt));

    return () => clearTimeout(timeout);
  }, [session]);

  async function logout(): Promise<void> {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError('');
    try {
      await mobileGatewaySession.logout();
      router.replace('/');
    } catch {
      setLogoutError('No pudimos cerrar la sesión. Intentá nuevamente.');
    } finally {
      setLogoutBusy(false);
    }
  }

  return { logout, logoutBusy, logoutError };
}
