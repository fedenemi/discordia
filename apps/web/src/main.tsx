import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  createGatewayLogin,
  createGatewayLogout,
  createGatewayRefresh,
} from '@discordia/shared';

import { App } from './App';
import { loadWebConfig } from './core/config';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element was not found');
}

const { apiBaseUrl } = loadWebConfig();
const login = createGatewayLogin(apiBaseUrl, 'cookie');
const logout = createGatewayLogout(apiBaseUrl);
const refreshSession = createGatewayRefresh(apiBaseUrl);

createRoot(root).render(
  <StrictMode>
    <App login={login} logout={logout} refreshSession={refreshSession} />
  </StrictMode>,
);
