import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App';
import { Preview } from './app/Preview';
import { applyTheme, readStoredTheme } from './design/theme';
import './design/global.css';
import {
  googleLogin,
  login,
  logOut,
  readPlatformStatus,
  recovery,
  register,
  restoreSession,
  sessionRefresh,
  workspace,
} from './platform/session';
import {
  takeInvitationToken,
  takeRecoveryCredentials,
} from './platform/recoveryLink';

// Apply tokens before the first paint so the splash is already themed.
applyTheme(readStoredTheme());

const root = document.getElementById('root');
if (!root) throw new Error('Root element is missing');

// Read before rendering so the proof is gone from the address bar at once.
const resetCredentials = takeRecoveryCredentials();
const invitationToken = takeInvitationToken();

// Development-only design preview with sample data and no backend.
const preview = import.meta.env.DEV && window.location.hash === '#preview';

createRoot(root).render(
  <StrictMode>
    {preview ? (
      <Preview />
    ) : (
      <App
        resetCredentials={resetCredentials}
        invitationToken={invitationToken}
        services={{
          login,
          register,
          recovery,
          googleLogin,
          readPlatformStatus,
          workspace,
          restoreSession,
          logOut,
          startSessionRefresh: sessionRefresh.start,
        }}
      />
    )}
  </StrictMode>,
);
