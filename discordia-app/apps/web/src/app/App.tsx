import {
  SESSION_EXPIRED_NOTICE,
  useAuthSession,
  useSessionExpired,
  useSessionRestoration,
  type PlatformStatusReader,
  type RecoveryCredentials,
  type ThemeName,
} from '@discordia/shared';
import { MotionConfig } from 'motion/react';
import { useEffect, useState } from 'react';

import { Logo } from '../design/Logo';
import { applyTheme, readStoredTheme, storeTheme } from '../design/theme';
import { AuthScreen, type AuthServices } from '../features/auth/AuthScreen';
import type { WorkspaceServices } from '../platform/services';
import { SignedIn } from './SignedIn';
import { Workspace } from './Workspace';

export type AppServices = AuthServices & {
  restoreSession: () => Promise<unknown>;
  logOut: () => Promise<void>;
  /** Starts token refresh scheduling; returns the function that stops it. */
  startSessionRefresh: () => () => void;
  readPlatformStatus: PlatformStatusReader;
  workspace: WorkspaceServices;
};

function Splash() {
  return (
    <div className="splash" role="status">
      <Logo className="splash__logo" size={64} />
      Conectando…
    </div>
  );
}

function useTheme() {
  const [theme, setTheme] = useState<ThemeName>(readStoredTheme);
  useEffect(() => applyTheme(theme), [theme]);
  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark';
    storeTheme(next);
    setTheme(next);
  }
  return { theme, toggle };
}

type AppProps = {
  services: AppServices;
  /** Proof from a recovery link, already removed from the address bar. */
  resetCredentials?: RecoveryCredentials;
  /** Invitation token from the link that opened the app. */
  invitationToken?: string;
};

/**
 * Application root. It gates every protected screen behind one session
 * restoration attempt and then switches between sign-in and the workspace on
 * the shared session store, so a login, a logout or a rejected refresh in any
 * feature changes the screen without an explicit navigation call.
 *
 * Restoration rejects both when there is no saved login and when the server
 * cannot be reached; the two are indistinguishable here, so either one shows
 * the sign-in screen and nothing is discarded (the cookie is not readable).
 *
 * A session that ends while the workspace is open is different: the sign-in
 * screen then says that it expired, and the workspace returns to the channel
 * that was open once the same user is back (`Workspace`).
 */
export function App({ services, resetCredentials, invitationToken }: AppProps) {
  const { theme, toggle } = useTheme();
  const { session } = useAuthSession();
  const expired = useSessionExpired();
  const restoration = useSessionRestoration(services.restoreSession);
  const { startSessionRefresh } = services;

  useEffect(() => startSessionRefresh(), [startSessionRefresh]);

  function screen() {
    if (session) {
      return (
        <SignedIn
          services={services.workspace}
          readPlatformStatus={services.readPlatformStatus}
        >
          <Workspace
            theme={theme}
            onToggleTheme={toggle}
            onLogOut={() => void services.logOut()}
            invitationToken={invitationToken}
          />
        </SignedIn>
      );
    }
    // A recovery link is handled without waiting for a session check.
    if (restoration.status === 'restoring' && !resetCredentials) {
      return <Splash />;
    }
    return (
      <AuthScreen
        services={services}
        notice={expired ? SESSION_EXPIRED_NOTICE : undefined}
        resetCredentials={resetCredentials}
        invitationToken={invitationToken}
      />
    );
  }

  // `reducedMotion="user"` makes every Motion component honour the OS setting.
  return <MotionConfig reducedMotion="user">{screen()}</MotionConfig>;
}
