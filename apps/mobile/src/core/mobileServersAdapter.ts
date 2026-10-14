import {
  createGatewayServersAdapter,
  createGatewayNavigationLiveAdapter,
  getActiveSession,
  ServerError,
  type CreateServerInput,
} from '@discordia/shared';
import { loadMobileConfig } from './config';
import { File } from 'expo-file-system';
import { openNativeSocket } from './mobileChannelMessagesAdapter';

const { apiBaseUrl } = loadMobileConfig();

function createMobileServerMultipartFormData(input: CreateServerInput): FormData {
  const form = new FormData();
  form.append('name', input.name);
  form.append('request_id', input.requestId);
  if (input.icon) {
    if (input.icon.kind !== 'native') {
      throw new ServerError('No pudimos preparar la imagen seleccionada.');
    }
    // Expo's default fetch serializes Blob-compatible files, not RN URI objects.
    // File reads the selected local URI without putting a boundary in our headers.
    form.append('icon', new File(input.icon.uri));
  }
  return form;
}

export const mobileServersAdapter = createGatewayServersAdapter({
  apiBaseUrl,
  navigationLive: createGatewayNavigationLiveAdapter(apiBaseUrl, openNativeSocket),
  createMultipartFormData: createMobileServerMultipartFormData,
  getAuthorization() {
    const session = getActiveSession();
    if (!session) return undefined;
    return {
      accessToken: session.accessToken,
      userId: session.identity.userId,
    };
  },
});
