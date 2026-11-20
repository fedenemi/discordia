import { GoogleLoginError, type GoogleProofProvider } from '@discordia/shared';
import {
  GoogleOneTapSignIn,
  isCancelledResponse,
  isSuccessResponse,
} from 'react-native-nitro-google-signin';

/**
 * Obtain a Google ID token bound to the server nonce through Android Credential
 * Manager. `webClientId` is the backend audience (the Web OAuth client), not the
 * Android client. Only the token leaves this module; Users decides which account
 * it belongs to. The native sheet cannot be cancelled from here, so an aborted
 * attempt is retired by the shared exchange and its late result is discarded.
 */
export function createGoogleProofProvider(webClientId: string): GoogleProofProvider {
  return async nonce => {
    let response;
    try {
      GoogleOneTapSignIn.configure({ webClientId, nonce });
      response = await GoogleOneTapSignIn.presentExplicitSignIn();
    } catch {
      throw new GoogleLoginError('unavailable');
    }
    if (isCancelledResponse(response)) throw new GoogleLoginError('cancelled');
    if (!isSuccessResponse(response) || !response.data.idToken) {
      throw new GoogleLoginError('failed');
    }
    return response.data.idToken;
  };
}
