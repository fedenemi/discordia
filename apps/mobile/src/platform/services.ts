import {
  appendSettingsFields,
  createGatewayChannelRoleOverridesAdapter,
  createGatewayInvitationsAdapter,
  createGatewayOwnershipTransfersAdapter,
  createGatewayRolesAdapter,
  type CustomEmojiImage,
  type ServerSettingsInput,
  createGatewayDirectAdapter,
  createGatewayNotificationHistoryAdapter,
  createGatewayPresenceAdapter,
  createGatewayProfileReader,
  createGatewayProfileUpdater,
  createGatewayPublicProfileAdapter,
  createGatewayPushNotificationsAdapter,
  createGatewayTwoFactorAdapter,
  createGatewayUserBlocksAdapter,
  createGatewayVoicePresenceAdapter,
  createGatewayChannelMessagesAdapter,
  createGatewayMentionOptionsReader,
  createGatewayMessageAttachments,
  createGatewayMessageSearchReader,
  createGatewayModerationAdapter,
  createGatewayProfileNamesReader,
  createGatewayProfileSummariesReader,
  createGatewayInvitationRedemption,
  createGatewayNavigationLiveAdapter,
  createGatewayServersAdapter,
  createGatewaySettingsLiveAdapter,
  createGatewayUnreadAdapter,
  createGatewayUnreadLiveAdapter,
  getActiveSession,
  ServerError,
  type CreateServerInput,
  type PrivateCallOptions,
  type ProfileAvatarUpload,
  type VoiceRoomOptions,
  createLiveGateway,
} from '@discordia/shared';

import { apiBaseUrl, gatewaySession, sessionFetch } from './session';
import { createCallAudio, createVoiceRoomMedia } from './webrtc';

type NativeWebSocket = new (
  url: string,
  protocols: string[] | null,
  options: { headers: Record<string, string> },
) => WebSocket;

/**
 * Open the Gateway socket the way a native client authenticates: with an
 * `Authorization: Bearer` header on the upgrade request. The browser cannot set
 * headers and therefore smuggles the token in a subprotocol; React Native's
 * WebSocket accepts a third `{ headers }` argument, so the token stays out of
 * the negotiated protocol list here.
 */
export function openGatewaySocket(url: string, accessToken: string): WebSocket {
  const Socket = WebSocket as unknown as NativeWebSocket;
  return new Socket(url, null, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

/**
 * React Native uploads a file by appending a `{ uri, name, type }` descriptor;
 * there is no Blob for a picked image. The shared default only knows the Web
 * shape, so the native encoding lives here.
 */
function createServerFormData(input: CreateServerInput): FormData {
  const form = new FormData();
  form.append('name', input.name);
  form.append('request_id', input.requestId);
  if (input.icon) {
    if (input.icon.kind !== 'native') {
      throw new ServerError('No pudimos preparar la imagen seleccionada.');
    }
    const file = {
      uri: input.icon.uri,
      name: input.icon.fileName,
      type: input.icon.mimeType,
    };
    form.append('icon', file as unknown as Blob);
  }
  return form;
}

/** A picked native file as the `{ uri, name, type }` part React Native uploads. */
function nativeFile(upload: CustomEmojiImage): Blob {
  if (upload.kind !== 'native') {
    throw new ServerError('No pudimos preparar la imagen seleccionada.');
  }
  const file = { uri: upload.uri, name: upload.fileName, type: upload.mimeType };
  return file as unknown as Blob;
}

/** Native encoding of a settings change: fields plus any replaced image. */
function createSettingsFormData(input: ServerSettingsInput): FormData {
  const form = new FormData();
  appendSettingsFields(form, input);
  for (const field of ['icon', 'banner'] as const) {
    const operation = input[field];
    if (operation?.action === 'replace') {
      form.append(field, nativeFile(operation.upload));
    }
  }
  return form;
}

function createEmojiFormData(name: string, image: CustomEmojiImage): FormData {
  const form = new FormData();
  form.append('name', name);
  form.append('image', nativeFile(image));
  return form;
}

/**
 * Servers through the Gateway, with live navigation and settings invalidation.
 *
 * Like every adapter in this file that makes HTTP calls, it is given the
 * session-aware `fetch`, which is how a rejected session is noticed on any
 * feature call. A new adapter must be given it too.
 */
export const serversAdapter = createGatewayServersAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
  navigationLive: createGatewayNavigationLiveAdapter(apiBaseUrl, openGatewaySocket),
  settingsLive: createGatewaySettingsLiveAdapter(apiBaseUrl, openGatewaySocket),
  createMultipartFormData: createServerFormData,
  settingsMultipart: createSettingsFormData,
  customEmojiMultipart: createEmojiFormData,
  getAuthorization: () => {
    const session = getActiveSession();
    return session
      ? { accessToken: session.accessToken, userId: session.identity.userId }
      : undefined;
  },
});

export const unreadAdapter = createGatewayUnreadAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const unreadLiveAdapter = createGatewayUnreadLiveAdapter(
  apiBaseUrl,
  openGatewaySocket,
);
export const redeemInvitation = createGatewayInvitationRedemption(
  apiBaseUrl,
  sessionFetch,
);

/**
 * Channel messaging. Writes and live delivery share one `/ws` connection per
 * open channel; history, search, mention options and profile names are plain
 * Gateway reads. Every adapter takes the access token from the session store at
 * request time, so a token refresh needs no rewiring.
 */
export const channelMessagesAdapter = createGatewayChannelMessagesAdapter(
  apiBaseUrl,
  openGatewaySocket,
  sessionFetch,
);
export const attachmentsAdapter = createGatewayMessageAttachments(
  apiBaseUrl,
  sessionFetch,
);
export const searchMessages = createGatewayMessageSearchReader(apiBaseUrl, sessionFetch);
export const readMentionOptions = createGatewayMentionOptionsReader(
  apiBaseUrl,
  sessionFetch,
);
export const readProfileNames = createGatewayProfileNamesReader(apiBaseUrl, sessionFetch);
export const readProfileSummaries = createGatewayProfileSummariesReader(
  apiBaseUrl,
  sessionFetch,
);
export const moderationAdapter = createGatewayModerationAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});

/**
 * React Native has no Blob for a picked image: the avatar travels as a
 * `{ uri, name, type }` descriptor, which the shared default (Web shape only)
 * rejects.
 */
function appendNativeAvatar(form: FormData, avatar: ProfileAvatarUpload): void {
  if (!('uri' in avatar)) throw new Error('Avatar must be a picked native file');
  const file = { uri: avatar.uri, name: avatar.fileName, type: avatar.mimeType };
  form.append('avatar', file as unknown as Blob);
}

/**
 * Direct messages, presence, profiles and account settings. Direct messages
 * and presence each own one `/ws` connection for the whole login; the rest are
 * plain Gateway reads and writes.
 */
export const directAdapter = createGatewayDirectAdapter(
  apiBaseUrl,
  openGatewaySocket,
  sessionFetch,
);

/** The session socket every live update arrives on. */
export const liveGateway = createLiveGateway(apiBaseUrl, openGatewaySocket);
export const presenceAdapter = createGatewayPresenceAdapter(
  apiBaseUrl,
  openGatewaySocket,
);
export const userBlocksAdapter = createGatewayUserBlocksAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const publicProfileAdapter = createGatewayPublicProfileAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const readOwnProfile = createGatewayProfileReader(apiBaseUrl, {
  fetch: sessionFetch,
});
export const updateOwnProfile = createGatewayProfileUpdater(apiBaseUrl, {
  fetch: sessionFetch,
  appendAvatar: appendNativeAvatar,
});
export const notificationHistoryAdapter = createGatewayNotificationHistoryAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const pushAdapter = createGatewayPushNotificationsAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const twoFactorAdapter = createGatewayTwoFactorAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});

const createId = () => globalThis.crypto.randomUUID();

/**
 * Voice. Rosters of rooms the user is only looking at come from the presence
 * watch; the room the user joins and private calls each own a `/ws` connection
 * and a WebRTC mesh built on `react-native-webrtc`. The option objects are
 * module constants because the providers recreate their owner (and would drop
 * the call) if they received a new reference.
 */
export const voicePresenceAdapter = createGatewayVoicePresenceAdapter(
  apiBaseUrl,
  openGatewaySocket,
);
export const voiceRoomOptions: VoiceRoomOptions = {
  base: apiBaseUrl,
  open: openGatewaySocket,
  media: createVoiceRoomMedia,
  createId,
};
export const privateCallOptions: PrivateCallOptions = {
  base: apiBaseUrl,
  open: openGatewaySocket,
  audio: createCallAudio,
  refresh: gatewaySession.refresh,
  createId,
};
/**
 * Adapters used only by server administration. Settings, forbidden words,
 * custom emojis, metrics and deletion hang off `serversAdapter`.
 */
export const rolesAdapter = createGatewayRolesAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const channelOverridesAdapter = createGatewayChannelRoleOverridesAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const ownershipTransfersAdapter = createGatewayOwnershipTransfersAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export const invitationsAdapter = createGatewayInvitationsAdapter({
  apiBaseUrl,
  fetch: sessionFetch,
});
export { apiBaseUrl };
