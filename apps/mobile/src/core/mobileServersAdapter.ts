import {
  createGatewayServersAdapter,
  createGatewayNavigationLiveAdapter,
  createGatewaySettingsLiveAdapter,
  appendSettingsFields,
  type CustomEmojiImage,
  type ServerSettingsInput,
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
  settingsLive: createGatewaySettingsLiveAdapter(apiBaseUrl, openNativeSocket),
  settingsMultipart: createMobileSettingsMultipart,
  customEmojiMultipart: createMobileCustomEmojiMultipart,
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

/** Exactly the two parts Servers accepts: `name`, then the picked file as `image`. */
export function createMobileCustomEmojiMultipart(
  name: string,
  image: CustomEmojiImage,
): FormData {
  if (image.kind !== 'native')
    throw new ServerError('No pudimos preparar la imagen seleccionada.');
  const form = new FormData();
  form.append('name', name);
  form.append('image', new File(image.uri));
  return form;
}

/** Expo's File supplies Blob-compatible bytes; local URIs never become JSON image references. */
export function createMobileSettingsMultipart(input: ServerSettingsInput): FormData {
  const form = new FormData();
  appendSettingsFields(form, input);
  for (const field of ['icon', 'banner'] as const) {
    const operation = input[field];
    if (operation?.action !== 'replace') continue;
    if (operation.upload.kind !== 'native')
      throw new ServerError('No pudimos preparar la imagen seleccionada.');
    form.append(field, new File(operation.upload.uri));
  }
  return form;
}
