import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  clearActiveSession,
  createGatewayLogin,
  createGatewayLogout,
  createGatewayRefresh,
  setAuthenticatedUser,
  type LoginHandler,
  type LogoutHandler,
  type RefreshSessionHandler,
} from '@discordia/shared';

import { App } from './App';
import { loadWebConfig } from './core/config';
import {
  forgetSessionUser,
  rememberSessionUser,
  restoreSessionUser,
} from './core/sessionUserStorage';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element was not found');
}

const { apiBaseUrl } = loadWebConfig();
const gatewayLogin = createGatewayLogin(apiBaseUrl, 'cookie');
const gatewayLogout = createGatewayLogout(apiBaseUrl);
const gatewayRefreshSession = createGatewayRefresh(apiBaseUrl);

const login: LoginHandler = async (input) => {
  const user = await gatewayLogin(input);
  rememberSessionUser(user);
  return user;
};

const logout: LogoutHandler = async () => {
  await gatewayLogout();
  forgetSessionUser();
};

const refreshSession: RefreshSessionHandler = async () => {
  try {
    await gatewayRefreshSession();
  } catch (error) {
    forgetSessionUser();
    throw error;
  }
};

async function start(rootElement: HTMLElement) {
  const restoredUser = await restoreSessionUser(refreshSession);
  if (restoredUser) setAuthenticatedUser(restoredUser);
  else clearActiveSession();

  createRoot(rootElement).render(
    <StrictMode>
      <App login={login} logout={logout} refreshSession={refreshSession} />
    </StrictMode>,
  );
}

void start(root);
