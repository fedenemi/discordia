import { WebPlatformStatus } from './features/platformStatus/PlatformStatus';
import {
  createGatewayPlatformStatusReader,
  createLiveGateway,
  LiveGatewayProvider,
  LiveProfileRefresh,
} from '@discordia/shared';
import { PublicProfileProvider } from './features/profile/ConnectedPublicProfile';
import { bindWebPresenceLifecycle } from './core/webPresence';
import { WebPrivateCalls } from './features/privateCalls/PrivateCalls';
import { bindWebDirectLifecycle } from './features/directMessages/DirectSession';
import { openBrowserSocket } from './core/webChannelMessagesAdapter';
import { StrictMode } from 'react';
import { ToastProvider } from './components/ui/ActionToast';
import { createRoot } from 'react-dom/client';
import {
  clearActiveSession,
  PresenceProvider,
  createGatewayPresenceAdapter,
  createGatewayPublicProfileAdapter,
  createGatewayDirectAdapter,
  DirectMessagesProvider,
  createGatewayMessageSearchReader,
  createGatewayProfileNamesReader,
  createGatewayProfileSummariesReader,
  createGatewayRolesAdapter,
  createGatewayChannelRoleOverridesAdapter,
  createGatewayModerationAdapter,
  createGatewayLogin,
  createGatewayGoogleLogin,
  createGatewayLogout,
  createGatewayPushNotificationsAdapter,
  deletePushDeviceBeforeLogout,
  createGatewayProfileReader,
  createGatewayRefresh,
  createGatewayRegistration,
  createGatewayPasswordRecovery,
  createGatewayInvitationsAdapter,
  createGatewayUnreadAdapter,
  createGatewayUserBlocksAdapter,
  createGatewayTwoFactorAdapter,
  isTwoFactorLoginChallenge,
  NotificationSessionProvider,
  ServerMetadataSessionProvider,
  createGatewayInvitationRedemption,
  setAuthenticatedUser,
  setActiveSession,
  type LoginHandler,
  type LogoutHandler,
  type RefreshSessionHandler,
  type RegisterHandler,
} from '@discordia/shared';

import { App } from './App';
import { createWebGoogleProof } from './core/webGoogleProof';
import { RegistrationEnergyProvider } from './features/auth/RegistrationEnergy';
import { consumeInvitationToken } from './features/auth/routing';
import { loadWebConfig, loadWebPushConfig } from './core/config';
import {
  readWebPushInstallationId,
  startWebPushOpenBridge,
} from './core/webPush';
import { WebPushNotifications } from './features/notifications/WebPushNotifications';
import { createWebProfileUpdater } from './core/webProfileUpdater';
import { createWebSessionIdentityResolver } from './core/webSessionIdentity';
import { SessionBootstrap } from './core/SessionBootstrap';
import { createWebServersAdapter } from './core/webServersAdapter';
import { WebServerMetadataLifecycle } from './core/WebServerMetadataLifecycle';
import { createWebOwnershipTransfersAdapter } from './core/webOwnershipTransfersAdapter';
import { createWebChannelMessagesAdapter } from './core/webChannelMessagesAdapter';
import { createWebVoicePresenceAdapter } from './core/webVoicePresenceAdapter';
import { createWebUnreadLiveAdapter } from './core/webUnreadLiveAdapter';
import { WebUnreadLifecycle } from './core/WebUnreadLifecycle';
import { LiveConnectionBanner } from './features/live/LiveConnectionBanner';
import {
  forgetSessionUser,
  restoreSessionUser,
} from './core/sessionUserStorage';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element was not found');
}

// Strip the secret before session restoration makes any network request.
const initialInviteToken = consumeInvitationToken();
// A window opened from a notification receives its target during startup.
startWebPushOpenBridge();

const { apiBaseUrl } = loadWebConfig();
const platformStatusReader = createGatewayPlatformStatusReader(apiBaseUrl);
const liveGateway = createLiveGateway(apiBaseUrl, openBrowserSocket);
const publicProfileAdapter = createGatewayPublicProfileAdapter({ apiBaseUrl });
const messageSearchReader = createGatewayMessageSearchReader(apiBaseUrl);
const presenceAdapter = createGatewayPresenceAdapter(
  apiBaseUrl,
  openBrowserSocket,
);
const directAdapter = createGatewayDirectAdapter(apiBaseUrl, openBrowserSocket);
const gatewayLogin = createGatewayLogin(apiBaseUrl, 'cookie');
const gatewayRegister = createGatewayRegistration(apiBaseUrl, 'cookie');
const gatewayPasswordRecovery = createGatewayPasswordRecovery(apiBaseUrl);
const gatewayLogout = createGatewayLogout(apiBaseUrl);
const gatewayRefreshSession = createGatewayRefresh(apiBaseUrl);
const webChannelMessagesAdapter = createWebChannelMessagesAdapter(apiBaseUrl);
const webVoicePresenceAdapter = createWebVoicePresenceAdapter(apiBaseUrl);
const gatewayServersAdapter = createWebServersAdapter(apiBaseUrl);
const gatewayOwnershipTransfersAdapter =
  createWebOwnershipTransfersAdapter(apiBaseUrl);
const gatewayRolesAdapter = createGatewayRolesAdapter({ apiBaseUrl });
const channelRoleOverridesAdapter = createGatewayChannelRoleOverridesAdapter({
  apiBaseUrl,
});
const gatewayProfileSummariesReader =
  createGatewayProfileSummariesReader(apiBaseUrl);
const gatewayProfileNamesReader = createGatewayProfileNamesReader(apiBaseUrl);
const gatewayModerationAdapter = createGatewayModerationAdapter({ apiBaseUrl });
const gatewayProfileReader = createGatewayProfileReader(apiBaseUrl);
const resolveWebSessionIdentity =
  createWebSessionIdentityResolver(gatewayProfileReader);
const gatewayProfileUpdater = createWebProfileUpdater(apiBaseUrl);
const gatewayInvitationsAdapter = createGatewayInvitationsAdapter({
  apiBaseUrl,
});
const gatewayUnreadAdapter = createGatewayUnreadAdapter({ apiBaseUrl });
const gatewayUserBlocksAdapter = createGatewayUserBlocksAdapter({ apiBaseUrl });
const gatewayTwoFactorAdapter = createGatewayTwoFactorAdapter({ apiBaseUrl });
const webUnreadLiveAdapter = createWebUnreadLiveAdapter(apiBaseUrl);
const redeemInvitation = createGatewayInvitationRedemption(apiBaseUrl);
const pushAdapter = createGatewayPushNotificationsAdapter({ apiBaseUrl });
const pushConfig = loadWebPushConfig();

const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID as
  string | undefined;
const googleLogin = googleClientId
  ? createGatewayGoogleLogin({
      apiBaseUrl,
      delivery: 'cookie',
      proofProvider: createWebGoogleProof(googleClientId),
      activate: async (session, user) => {
        setActiveSession(session);
        return resolveWebSessionIdentity(user);
      },
    })
  : undefined;

const login: LoginHandler = async (input) => {
  const result = await gatewayLogin(input);
  if (isTwoFactorLoginChallenge(result)) {
    return {
      ...result,
      complete: async (factor) =>
        resolveWebSessionIdentity(await result.complete(factor)),
    };
  }
  return resolveWebSessionIdentity(result);
};

const register: RegisterHandler = async (input) => {
  const user = await gatewayRegister(input);
  return resolveWebSessionIdentity(user);
};

const logout: LogoutHandler = async () => {
  // Unbind this browser while the session can still authorize the request.
  await deletePushDeviceBeforeLogout(pushAdapter, readWebPushInstallationId());
  await gatewayLogout();
  forgetSessionUser();
};

const refreshSession: RefreshSessionHandler = async () => {
  try {
    await gatewayRefreshSession();
  } catch (error) {
    forgetSessionUser();
    throw error;
  }
};

/**
 * Startup uses the raw refresh adapter: the in-session wrapper would erase the
 * label on an outage. Keep identity unpublished until restoration completes,
 * including profile-label persistence; a failed attempt stays behind the gate.
 */
async function restoreWebSession() {
  try {
    const restoredUser = await restoreSessionUser(gatewayRefreshSession);
    if (restoredUser) {
      setAuthenticatedUser(await resolveWebSessionIdentity(restoredUser));
    } else clearActiveSession();
  } catch (error) {
    clearActiveSession();
    throw error;
  }
}

createRoot(root).render(
  <StrictMode>
    <SessionBootstrap restore={restoreWebSession}>
      <ToastProvider>
        <LiveGatewayProvider gateway={liveGateway}>
          <LiveConnectionBanner />
          <LiveProfileRefresh />
          <WebPlatformStatus reader={platformStatusReader} />
          <PresenceProvider
            adapter={presenceAdapter}
            bindLifecycle={bindWebPresenceLifecycle}
          >
            <PublicProfileProvider adapter={publicProfileAdapter}>
              <ServerMetadataSessionProvider adapter={gatewayServersAdapter}>
                <WebServerMetadataLifecycle />
                <NotificationSessionProvider
                  adapter={gatewayUnreadAdapter}
                  canAlert={() => document.visibilityState === 'visible'}
                  liveAdapter={webUnreadLiveAdapter}
                >
                  <WebUnreadLifecycle />
                  <DirectMessagesProvider
                    adapter={directAdapter}
                    names={gatewayProfileSummariesReader}
                    bindLifecycle={bindWebDirectLifecycle}
                  >
                    <WebPushNotifications
                      adapter={pushAdapter}
                      config={pushConfig}
                    />
                    <RegistrationEnergyProvider>
                      <WebPrivateCalls
                        base={apiBaseUrl}
                        refresh={refreshSession}
                        names={gatewayProfileSummariesReader}
                      >
                        <App
                          login={login}
                          googleLogin={googleLogin}
                          userBlocksAdapter={gatewayUserBlocksAdapter}
                          register={register}
                          logout={logout}
                          refreshSession={refreshSession}
                          recoveryAdapter={gatewayPasswordRecovery}
                          profileReader={gatewayProfileReader}
                          profileUpdater={gatewayProfileUpdater}
                          serversAdapter={gatewayServersAdapter}
                          rolesAdapter={gatewayRolesAdapter}
                          channelRoleOverridesAdapter={
                            channelRoleOverridesAdapter
                          }
                          roleMemberNamesReader={gatewayProfileNamesReader}
                          memberRolesAdapter={gatewayRolesAdapter}
                          profileNamesReader={gatewayProfileNamesReader}
                          profileSummariesReader={gatewayProfileSummariesReader}
                          moderationAdapter={gatewayModerationAdapter}
                          messagesAdapter={webChannelMessagesAdapter}
                          messageSearchReader={messageSearchReader}
                          voicePresenceAdapter={webVoicePresenceAdapter}
                          invitationsAdapter={gatewayInvitationsAdapter}
                          unreadAdapter={gatewayUnreadAdapter}
                          ownershipTransfersAdapter={
                            gatewayOwnershipTransfersAdapter
                          }
                          redeemInvitation={redeemInvitation}
                          initialInviteToken={initialInviteToken}
                          twoFactorAdapter={gatewayTwoFactorAdapter}
                        />
                      </WebPrivateCalls>
                    </RegistrationEnergyProvider>
                  </DirectMessagesProvider>
                </NotificationSessionProvider>
              </ServerMetadataSessionProvider>
            </PublicProfileProvider>
          </PresenceProvider>
        </LiveGatewayProvider>
      </ToastProvider>
    </SessionBootstrap>
  </StrictMode>,
);
