import { router } from 'expo-router';
import { useEffect, useState } from 'react';

import { getActiveSession, useAuthSession } from '@discordia/shared';

import { mobileGatewaySession } from './mobileGatewaySession';
import { unregisterMobilePushDevice } from './mobilePushDevice';
import { clearNativeInvitation } from './nativeInvitation';
import { sessionRefreshDelay } from './sessionTiming';

/**
 * Schedule Mobile refresh and logout effects for the shared active session.
 * Home and Profile can each own a timer, so a timer checks its captured
 * (userId, sessionId) before asking Shared to refresh. Shared serializes the
 * storage and Gateway work and clears failed refreshes; this hook navigates to
 * login only when that rejection leaves no active session. The identity check
 * prevents an old timer or logout completion from redirecting a newer login.
 * Effect cleanup cancels each timer. Logout first deletes this installation's push
 * registration (bounded and best effort, see `deletePushDeviceBeforeLogout`) while the
 * session can still authorize it. Failed remote logout keeps the session and
 * invitation state so the screen can show its existing error feedback. These
 * checks cover this process's shared session state, not other devices or
 * external SecureStore writers.
 */
export function useMobileSessionLifecycle() {
  const { session } = useAuthSession();
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  useEffect(() => {
    if (!session) return;

    const timeout = setTimeout(() => {
      const activeSession = getActiveSession();
      if (
        activeSession?.identity.userId !== session.identity.userId ||
        activeSession?.identity.sessionId !== session.identity.sessionId
      ) {
        return;
      }

      void mobileGatewaySession.refresh().catch(() => {
        if (getActiveSession()) return;
        clearNativeInvitation();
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
      // Unbind this device while the session can still authorize the request.
      await unregisterMobilePushDevice();
      await mobileGatewaySession.logout();
      if (getActiveSession()) return;
      clearNativeInvitation();
      router.replace('/');
    } catch {
      setLogoutError('No pudimos cerrar la sesión. Intentá nuevamente.');
    } finally {
      setLogoutBusy(false);
    }
  }

  return { logout, logoutBusy, logoutError };
}
