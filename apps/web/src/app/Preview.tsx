import {
  setActiveSession,
  setAuthenticatedUser,
  type ThemeName,
} from '@discordia/shared';
import { MotionConfig } from 'motion/react';
import { useEffect, useState } from 'react';

import { applyTheme } from '../design/theme';
import { createLocalWorkspaceServices } from '../platform/services';
import { SignedIn } from './SignedIn';
import { Workspace } from './Workspace';

const services = createLocalWorkspaceServices();
const unavailable = async () => {
  throw new Error('platform_status_unavailable');
};

/** A fake login so the in-memory adapters accept requests. */
function signInLocally() {
  setActiveSession({
    accessToken: 'preview',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId: 'preview-user', sessionId: 'preview', isStaff: false },
  });
  setAuthenticatedUser({ email: 'vos@example.com', displayName: 'Vos' });
}

/**
 * Design preview of the workspace with in-memory services and no backend. It is
 * reachable only from a development build (`/#preview`): servers, categories
 * and channels created here live in memory, so the whole navigation flow can be
 * tried without a Gateway.
 */
export function Preview() {
  const [theme, setTheme] = useState<ThemeName>('dark');
  const [ready, setReady] = useState(false);
  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    signInLocally();
    setReady(true);
  }, []);
  if (!ready) return null;
  return (
    <MotionConfig reducedMotion="user">
      <SignedIn services={services} readPlatformStatus={unavailable}>
        <Workspace
          theme={theme}
          onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          onLogOut={() => undefined}
        />
      </SignedIn>
    </MotionConfig>
  );
}
