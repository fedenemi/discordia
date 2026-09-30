import { setActiveSession } from './activeSession';
import { AuthError, type AuthErrorCode } from './authError';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  type AuthenticatedSession,
  type GatewaySessionClient,
  type GatewaySessionErrorCode,
  type RefreshTokenDelivery,
} from './gatewaySessionClient';
import type {
  AuthenticatedUser,
  RegisterHandler,
  RegisterInput,
} from './types';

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
  registration_uncertain: {
    code: 'registration_uncertain',
    message:
      'No pudimos confirmar la creación de la cuenta. Intentá iniciar sesión antes de volver a registrarte.',
  },
};

export type GatewayRegistrationResult = Readonly<{
  session: AuthenticatedSession;
  user: AuthenticatedUser;
}>;

export async function registerGatewayAccount(
  client: Pick<GatewaySessionClient, 'registerAccount'>,
  input: RegisterInput,
): Promise<GatewayRegistrationResult> {
  try {
    return {
      session: await client.registerAccount(input),
      user: {
        email: input.email.trim().toLowerCase(),
        displayName: input.username.trim(),
      },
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
}

export function createGatewayRegistration(
  apiBaseUrl: string,
  refreshTokenDelivery: RefreshTokenDelivery,
): RegisterHandler {
  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery,
  });

  return async (input) => {
    const { session, user } = await registerGatewayAccount(client, input);
    setActiveSession(session);
    return user;
  };
}
