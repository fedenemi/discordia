import { getActiveSession, setActiveSession } from './activeSession';
import { AuthError } from './authError';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  isGatewayTwoFactorChallenge,
  type RefreshTokenDelivery,
} from './gatewaySessionClient';
import { TwoFactorError } from './twoFactor';
import type { AuthenticatedUser, LoginHandler, LogoutHandler } from './types';

export type RefreshSessionHandler = () => Promise<void>;

function displayNameFromEmail(email: string): string {
  return email.split('@')[0] || email;
}

export function gatewayTwoFactorError(
  error: GatewaySessionError,
): TwoFactorError {
  switch (error.code) {
    case 'invalid_two_factor_code':
      return new TwoFactorError('invalid_code', error.message);
    case 'invalid_two_factor_challenge':
      return new TwoFactorError('invalid_challenge', error.message);
    case 'two_factor_attempts_exceeded':
      return new TwoFactorError('attempts_exceeded', error.message);
    case 'invalid_request':
      return new TwoFactorError('invalid_request', error.message);
    case 'two_factor_unavailable':
      return new TwoFactorError('request_uncertain', error.message);
    default:
      return new TwoFactorError(
        'unexpected_response',
        'No pudimos confirmar el acceso. Iniciá sesión nuevamente.',
      );
  }
}

function presentationUser(emailInput: string): AuthenticatedUser {
  const email = emailInput.trim().toLowerCase();
  return { email, displayName: displayNameFromEmail(email) };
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
      const result = await client.beginPasswordSession(input);
      const user = presentationUser(input.email);
      if (isGatewayTwoFactorChallenge(result)) {
        return {
          kind: 'two_factor_required',
          expiresAt: result.expiresAt,
          async complete(factor) {
            try {
              setActiveSession(
                await client.completeTwoFactorSession(result.challenge, factor),
              );
              return user;
            } catch (error) {
              if (error instanceof GatewaySessionError)
                throw gatewayTwoFactorError(error);
              throw error;
            }
          },
        };
      }
      setActiveSession(result);
      return user;
    } catch (error) {
      if (error instanceof GatewaySessionError) {
        throw new AuthError('login_failed', error.message);
      }
      throw error;
    }
  };
}

export function createGatewayLogout(apiBaseUrl: string): LogoutHandler {
  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery: 'cookie',
  });

  return () => client.revokeCurrentSession();
}

export function createGatewayRefresh(
  apiBaseUrl: string,
): RefreshSessionHandler {
  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery: 'cookie',
  });

  return async () => {
    setActiveSession(
      await client.refreshSession(getActiveSession()?.refreshToken),
    );
  };
}
