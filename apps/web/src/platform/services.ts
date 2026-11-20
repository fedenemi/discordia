import {
  createGatewayChannelRoleOverridesAdapter,
  createGatewayInvitationsAdapter,
  createGatewayOwnershipTransfersAdapter,
  createGatewayRolesAdapter,
  createGatewayVoicePresenceAdapter,
  type PrivateCallOptions,
  type VoicePresenceAdapter,
  type VoiceRoomOptions,
  createGatewayDirectAdapter,
  createGatewayNotificationHistoryAdapter,
  createGatewayPresenceAdapter,
  createGatewayProfileReader,
  createGatewayProfileSummariesReader,
  createGatewayProfileUpdater,
  createGatewayPublicProfileAdapter,
  createGatewayPushNotificationsAdapter,
  createGatewayTwoFactorAdapter,
  createGatewayUserBlocksAdapter,
  type DirectAdapter,
  type NotificationHistoryAdapter,
  type PresenceAdapter,
  type ProfileReader,
  type ProfileSummariesReader,
  type ProfileUpdater,
  type PublicProfileAdapter,
  type PushNotificationsAdapter,
  type TwoFactorAdapter,
  type UserBlocksAdapter,
  createGatewayChannelMessagesAdapter,
  createGatewayMentionOptionsReader,
  createGatewayMessageAttachments,
  createGatewayMessageSearchReader,
  createGatewayModerationAdapter,
  createGatewayProfileNamesReader,
  createMockChannelMessagesAdapter,
  type ChannelMessagesAdapter,
  type MentionOptionsReader,
  type MessageAttachmentsAdapter,
  type MessageSearchReader,
  type ModerationAdapter,
  type ProfileNamesReader,
  createGatewayInvitationRedemption,
  createGatewayNavigationLiveAdapter,
  createGatewayServersAdapter,
  createGatewaySettingsLiveAdapter,
  createGatewayUnreadAdapter,
  createGatewayUnreadLiveAdapter,
  getActiveSession,
  mockServersAdapter,
  type InvitationRedemption,
  type ServersAdapter,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
  type UnreadLiveAdapter,
  createLiveGateway,
  type LiveGateway,
} from '@discordia/shared';

import { createWebPush, type WebPush } from './push';
import { createCallAudio, createVoiceRoomMedia } from './webrtc';

/**
 * People-facing services: direct messages, presence, profiles, blocks, the
 * notification history, push settings and two-factor management. They all need
 * the Gateway, so the in-memory preview runs without them.
 */
export type SocialServices = {
  directs: DirectAdapter;
  presence: PresenceAdapter;
  blocks: UserBlocksAdapter;
  publicProfiles: PublicProfileAdapter;
  profileSummaries: ProfileSummariesReader;
  readProfile: ProfileReader;
  updateProfile: ProfileUpdater;
  history: NotificationHistoryAdapter;
  push: PushNotificationsAdapter;
  /** Browser push registration for this installation. */
  webPush: WebPush;
  twoFactor: TwoFactorAdapter;
  voiceRoom: VoiceRoomOptions;
  voicePresence: VoicePresenceAdapter;
  calls: PrivateCallOptions;
};

/**
 * Adapters used only by server administration. The server's own settings,
 * forbidden words, custom emojis, metrics and deletion hang off
 * `servers.settings`, `servers.forbiddenWords`, and so on.
 */
export type AdminServices = {
  roles: ReturnType<typeof createGatewayRolesAdapter>;
  overrides: ReturnType<typeof createGatewayChannelRoleOverridesAdapter>;
  transfers: ReturnType<typeof createGatewayOwnershipTransfersAdapter>;
  invitations: ReturnType<typeof createGatewayInvitationsAdapter>;
};

/** Everything the signed-in workspace needs from the backend. */
export type WorkspaceServices = {
  servers: ServersAdapter;
  unread: UnreadAdapter;
  unreadLive: UnreadLiveAdapter;
  redeemInvitation: InvitationRedemption;
  messages: ChannelMessagesAdapter;
  attachments: MessageAttachmentsAdapter;
  /** Base URL the shared attachment draft uploads through. */
  attachmentsBase: string;
  searchMessages: MessageSearchReader;
  mentionOptions: MentionOptionsReader;
  profileNames: ProfileNamesReader;
  /** Absent in the preview: reporting needs the Gateway. */
  moderation?: ModerationAdapter;
  /** Absent in the preview. */
  social?: SocialServices;
  /** The session socket every live update arrives on. Absent in the preview. */
  live?: LiveGateway;
  /** Absent in the preview: administration needs the Gateway. */
  admin?: AdminServices;
};

/** Browsers cannot set headers on a WebSocket, so the token travels as a
 * subprotocol next to the protocol name the Gateway expects. */
const openSocket = (url: string, token: string) =>
  new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]);

function createSocialServices(
  apiBaseUrl: string,
  refresh: () => Promise<void>,
): SocialServices {
  const createId = () => crypto.randomUUID();
  const push = createGatewayPushNotificationsAdapter({ apiBaseUrl });
  return {
    directs: createGatewayDirectAdapter(apiBaseUrl, openSocket),
    presence: createGatewayPresenceAdapter(apiBaseUrl, openSocket),
    blocks: createGatewayUserBlocksAdapter({ apiBaseUrl }),
    publicProfiles: createGatewayPublicProfileAdapter({ apiBaseUrl }),
    profileSummaries: createGatewayProfileSummariesReader(apiBaseUrl),
    readProfile: createGatewayProfileReader(apiBaseUrl),
    updateProfile: createGatewayProfileUpdater(apiBaseUrl),
    history: createGatewayNotificationHistoryAdapter({ apiBaseUrl }),
    push,
    webPush: createWebPush(push),
    twoFactor: createGatewayTwoFactorAdapter({ apiBaseUrl }),
    voiceRoom: {
      base: apiBaseUrl,
      open: openSocket,
      media: createVoiceRoomMedia,
      createId,
    },
    voicePresence: createGatewayVoicePresenceAdapter(apiBaseUrl, openSocket),
    calls: {
      base: apiBaseUrl,
      open: openSocket,
      audio: createCallAudio,
      refresh,
      createId,
    },
  };
}

/**
 * Gateway-backed services. Every adapter reads the access token from the shared
 * session store at request time, so a token refresh needs no rewiring, and each
 * live adapter owns its own `/ws` connection (the shared design).
 */
export function createGatewayWorkspaceServices(
  apiBaseUrl: string,
  /** Renews the access token; calls use it to recover their socket. */
  refresh: () => Promise<void>,
): WorkspaceServices {
  return {
    servers: createGatewayServersAdapter({
      apiBaseUrl,
      navigationLive: createGatewayNavigationLiveAdapter(apiBaseUrl),
      settingsLive: createGatewaySettingsLiveAdapter(apiBaseUrl),
      getAuthorization: () => {
        const session = getActiveSession();
        return session
          ? {
              accessToken: session.accessToken,
              userId: session.identity.userId,
            }
          : undefined;
      },
    }),
    unread: createGatewayUnreadAdapter({ apiBaseUrl }),
    unreadLive: createGatewayUnreadLiveAdapter(apiBaseUrl),
    redeemInvitation: createGatewayInvitationRedemption(apiBaseUrl),
    messages: createGatewayChannelMessagesAdapter(apiBaseUrl, openSocket),
    attachments: createGatewayMessageAttachments(apiBaseUrl),
    attachmentsBase: apiBaseUrl,
    searchMessages: createGatewayMessageSearchReader(apiBaseUrl),
    mentionOptions: createGatewayMentionOptionsReader(apiBaseUrl),
    profileNames: createGatewayProfileNamesReader(apiBaseUrl),
    moderation: createGatewayModerationAdapter({ apiBaseUrl }),
    social: createSocialServices(apiBaseUrl, refresh),
    live: createLiveGateway(apiBaseUrl, openSocket),
    admin: {
      roles: createGatewayRolesAdapter({ apiBaseUrl }),
      overrides: createGatewayChannelRoleOverridesAdapter({ apiBaseUrl }),
      transfers: createGatewayOwnershipTransfersAdapter({ apiBaseUrl }),
      invitations: createGatewayInvitationsAdapter({ apiBaseUrl }),
    },
  };
}

const needsGateway = async (): Promise<never> => {
  throw new Error('This operation needs the Gateway');
};

const quiet = (serverId: string): ServerUnreadSnapshot => ({
  serverId,
  hasUnread: false,
  unreadChannelIds: [],
});

/**
 * In-memory services for the design preview and for tests: the shared mock
 * servers adapter, no unread activity and a live channel that never connects.
 */
export function createLocalWorkspaceServices(): WorkspaceServices {
  return {
    servers: mockServersAdapter,
    unread: { readServer: async (serverId) => quiet(serverId) },
    unreadLive: {
      connect: () => ({
        setScopes: () => undefined,
        ack: () => undefined,
        resync: () => undefined,
        close: () => undefined,
      }),
    },
    redeemInvitation: async () => {
      throw new Error('Invitations need the Gateway');
    },
    messages: createMockChannelMessagesAdapter(),
    attachments: {
      reserve: needsGateway,
      upload: needsGateway,
      download: needsGateway,
      cancel: needsGateway,
    },
    attachmentsBase: 'http://localhost',
    searchMessages: async () => ({ items: [], nextCursor: null }),
    mentionOptions: async () => ({
      options: [],
      nextCursor: null,
      canMentionEveryone: false,
    }),
    profileNames: async () => new Map(),
  };
}
