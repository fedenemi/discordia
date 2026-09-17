import { setActiveSession } from './activeSession';
import { AuthError, type AuthErrorCode } from './authError';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  type GatewaySessionErrorCode,
  type RefreshTokenDelivery,
} from './gatewaySessionClient';
import type { RegisterHandler } from './types';

const REGISTRATION_ERRORS: Partial<
  Record<GatewaySessionErrorCode, { code: AuthErrorCode; message: string }>
> = {
  email_in_use: {
    code: 'email_in_use',
    message: 'Ese correo electrónico ya está en uso.',
  },
  invalid_email: {
    code: 'invalid_email',
    message: 'Ingresá un correo electrónico válido.',
  },
  weak_password: {
    code: 'weak_password',
    message:
      'Usá al menos 8 caracteres, una mayúscula, una minúscula y un número.',
  },
  invalid_display_name: {
    code: 'invalid_display_name',
    message: 'Ingresá un nombre de usuario válido.',
  },
  invalid_request: {
    code: 'registration_failed',
    message: 'Revisá los datos ingresados e intentá nuevamente.',
  },
};

export function createGatewayRegistration(
  apiBaseUrl: string,
  refreshTokenDelivery: RefreshTokenDelivery,
): RegisterHandler {
  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery,
  });

  return async (input) => {
    try {
      const session = await client.registerAccount(input);
      setActiveSession(session);
      return {
        email: input.email.trim().toLowerCase(),
        displayName: input.username.trim(),
      };
    } catch (error) {
      if (error instanceof GatewaySessionError) {
        const mapped = REGISTRATION_ERRORS[error.code];
        throw new AuthError(
          mapped?.code ?? 'registration_failed',
          mapped?.message ?? error.message,
        );
      }
      throw error;
    }
  };
}
