import {
  clearActiveSession,
  createGatewayGoogleLogin,
  createGatewayLogin,
  createGatewayLogout,
  createGatewayPasswordRecovery,
  createGatewayPlatformStatusReader,
  createGatewayProfileReader,
  createGatewayRefresh,
  createGatewayRegistration,
  createSessionRefresh,
  normalizeApiBaseUrl,
} from '@discordia/shared';

import { createGoogleProofProvider } from './googleProof';
import { createProfileAwareRestore } from './restore';
import { createGatewayWorkspaceServices } from './services';

/** The only backend the browser talks to. Missing configuration fails at startup. */
export const apiBaseUrl = normalizeApiBaseUrl(
  import.meta.env.VITE_API_BASE_URL,
  'VITE_API_BASE_URL',
);

/**
 * Browser session wiring. The refresh token lives in an HttpOnly cookie the page
 * cannot read, so every call here uses cookie delivery and the access token only
 * ever exists in memory (the shared session store).
 */
export const login = createGatewayLogin(apiBaseUrl, 'cookie');
export const register = createGatewayRegistration(apiBaseUrl, 'cookie');
export const recovery = createGatewayPasswordRecovery(apiBaseUrl);
const refreshSession = createGatewayRefresh(apiBaseUrl);
/** Startup restoration: refresh, then read the display name. */
export const restoreSession = createProfileAwareRestore(
  refreshSession,
  createGatewayProfileReader(apiBaseUrl),
);
export const readPlatformStatus = createGatewayPlatformStatusReader(apiBaseUrl);

export const workspace = createGatewayWorkspaceServices(
  apiBaseUrl,
  refreshSession,
);

const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();

/** Undefined when no Google client is configured, which hides the button. */
export const googleLogin = googleClientId
  ? createGatewayGoogleLogin({
      apiBaseUrl,
      delivery: 'cookie',
      proofProvider: createGoogleProofProvider(googleClientId),
    })
  : undefined;

const revoke = createGatewayLogout(apiBaseUrl);

export const sessionRefresh = createSessionRefresh({
  refresh: refreshSession,
  onInvalid: clearActiveSession,
});

/**
 * Leave the app. The local session is cleared even when revocation fails: the
 * user asked to leave this browser, and an unreachable server must not keep
 * protected screens open. The server session then expires on its own.
 */
export async function logOut(): Promise<void> {
  try {
    // While the session is still valid: afterwards the device could not be
    // removed, and this browser would keep receiving the account's pushes.
    await workspace.social?.webPush.forget();
    await revoke();
  } catch {
    // Revocation is best-effort; clearing below is what the user observes.
  } finally {
    clearActiveSession();
  }
}
