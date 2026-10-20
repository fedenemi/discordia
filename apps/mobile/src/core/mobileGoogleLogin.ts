import { Platform } from 'react-native';
import {
  createGatewayGoogleLogin,
  GoogleLoginError,
  type GoogleProofProvider,
} from '@discordia/shared';
import { mobileGatewaySession } from './mobileGatewaySession';
import { loadMobileConfig } from './config';

const clientId = process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID;

/** Android Credential Manager signs the server nonce; Users verifies the resulting ID token. */
export const mobileGoogleLogin =
  clientId && Platform.OS === 'android'
    ? createGatewayGoogleLogin({
        apiBaseUrl: loadMobileConfig().apiBaseUrl,
        delivery: 'body',
        activate: mobileGatewaySession.acceptSession,
        proofProvider: createMobileGoogleProof(clientId),
      })
    : undefined;

/** Keep native provider interaction separate from session persistence and HTTP. */
export function createMobileGoogleProof(clientId: string): GoogleProofProvider {
  return async (nonce, signal) => {
    try {
      // Lazy import keeps disabled Google auth usable in builds without the native module.
      const { GoogleOneTapSignIn, isSuccessResponse } =
        await import('react-native-nitro-google-signin');
      if (signal.aborted) throw new GoogleLoginError('cancelled');
      await GoogleOneTapSignIn.configure({
        webClientId: clientId,
        nonce,
        offlineAccess: false,
      });
      await GoogleOneTapSignIn.checkPlayServices();
      if (signal.aborted) throw new GoogleLoginError('cancelled');
      const result = await GoogleOneTapSignIn.presentExplicitSignIn();
      // Google's activity may temporarily background the app; route cancellation owns this attempt.
      if (signal.aborted || result.type === 'cancelled')
        throw new GoogleLoginError('cancelled');
      if (!isSuccessResponse(result)) throw new GoogleLoginError('unavailable');
      return result.data.idToken;
    } catch (error) {
      throw error instanceof GoogleLoginError
        ? error
        : new GoogleLoginError('unavailable');
    }
  };
}
