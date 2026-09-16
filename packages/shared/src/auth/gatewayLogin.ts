import { setActiveSession } from './activeSession';
import { AuthError } from './authError';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  type RefreshTokenDelivery,
} from './gatewaySessionClient';
import type { LoginHandler } from './types';

function displayNameFromEmail(email: string): string {
  return email.split('@')[0] || email;
}

export function createGatewayLogin(
  apiBaseUrl: string,
  refreshTokenDelivery: RefreshTokenDelivery,
): LoginHandler {
  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery,
  });

  return async (input) => {
    try {
      const session = await client.createSession(input);
      setActiveSession(session);

      const email = input.email.trim().toLowerCase();
      return { email, displayName: displayNameFromEmail(email) };
    } catch (error) {
      if (error instanceof GatewaySessionError) {
        throw new AuthError('login_failed', error.message);
      }
      throw error;
    }
  };
}
