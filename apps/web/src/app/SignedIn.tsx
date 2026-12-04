import {
  ActionToastProvider,
  DirectMessagesProvider,
  LiveGatewayProvider,
  LiveProfileRefresh,
  OwnershipTransferOffersProvider,
  PrivateCallsProvider,
  VoiceRoomProvider,
  type PrivateCallSession,
  PresenceProvider,
  UserBlocksProvider,
  type DirectSession,
  type PresenceSession,
  NotificationSessionProvider,
  ServerMetadataSessionProvider,
  useNotificationSession,
  type PlatformStatusReader,
} from '@discordia/shared';
import { createContext, useContext, useEffect, type ReactNode } from 'react';

import { ToastHost } from '../design/overlays';
import { LiveConnectionBanner } from '../features/live/LiveConnectionBanner';
import { StatusBanner } from '../features/status/StatusBanner';
import type { SocialServices, WorkspaceServices } from '../platform/services';

const ServicesContext = createContext<WorkspaceServices | undefined>(undefined);

/** Backend services for the signed-in tree; tests and the preview inject fakes. */
export function useServices(): WorkspaceServices {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('SignedIn is required');
  return services;
}

const pageVisible = () => document.visibilityState === 'visible';

/**
 * A hidden tab keeps every connection open, so showing it again reads nothing.
 * Returning to the tab only gives the unread session the chance to retry when
 * it is unhealthy; while it is healthy `focus` does no work.
 */
function NotificationLifecycle() {
  const { focus } = useNotificationSession();
  useEffect(() => {
    const onVisibility = () => {
      if (pageVisible()) focus();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', focus);
    };
  }, [focus]);
  return null;
}

/**
 * Presence follows what the user does: any input counts as activity, and a
 * hidden tab is reported as background so the server can show "idle".
 */
function bindPresence(owner: PresenceSession) {
  const visible = () => owner.setForeground(pageVisible());
  const events = ['pointerdown', 'keydown', 'wheel'] as const;
  visible();
  document.addEventListener('visibilitychange', visible);
  events.forEach((name) => window.addEventListener(name, owner.recordActivity));
  return () => {
    document.removeEventListener('visibilitychange', visible);
    events.forEach((name) =>
      window.removeEventListener(name, owner.recordActivity),
    );
  };
}

/**
 * The direct-message connection stays open while the tab is hidden, so a
 * background tab keeps receiving and showing it again reads nothing. Only a
 * network that comes back restarts it.
 */
function bindDirects(owner: DirectSession) {
  owner.resume();
  const online = () => owner.start();
  window.addEventListener('online', online);
  return () => window.removeEventListener('online', online);
}

/**
 * Calls keep ringing and talking while the tab is hidden: a call is exactly the
 * thing a user leaves in the background, so there is nothing to suspend.
 */
function bindCalls(owner: PrivateCallSession) {
  // Mounting only subscribes; `resume` is what opens the call socket.
  owner.resume();
  return () => undefined;
}

/**
 * Blocks, presence and direct messages, in the order they depend on each
 * other. Without social services (the preview) the children render alone and
 * the features that need them hide themselves.
 */
function SocialProviders({
  social,
  children,
}: {
  social: SocialServices | undefined;
  children: ReactNode;
}) {
  if (!social) return <>{children}</>;
  return (
    <UserBlocksProvider adapter={social.blocks}>
      <PresenceProvider adapter={social.presence} bindLifecycle={bindPresence}>
        <DirectMessagesProvider
          adapter={social.directs}
          names={social.profileSummaries}
          bindLifecycle={bindDirects}
        >
          <VoiceRoomProvider options={social.voiceRoom}>
            <PrivateCallsProvider
              options={social.calls}
              bindLifecycle={bindCalls}
            >
              {children}
            </PrivateCallsProvider>
          </VoiceRoomProvider>
        </DirectMessagesProvider>
      </PresenceProvider>
    </UserBlocksProvider>
  );
}

type SignedInProps = {
  services: WorkspaceServices;
  readPlatformStatus: PlatformStatusReader;
  children: ReactNode;
};

/**
 * The session socket and what hangs directly off it. Without a gateway (the
 * preview) the children render alone: the shared live hooks do nothing when no
 * provider is mounted, so each feature keeps the state it loaded.
 */
function Live({
  gateway,
  children,
}: {
  gateway: WorkspaceServices['live'];
  children: ReactNode;
}) {
  if (!gateway) return <>{children}</>;
  return (
    <LiveGatewayProvider gateway={gateway}>
      <LiveConnectionBanner />
      <LiveProfileRefresh />
      {children}
    </LiveGatewayProvider>
  );
}

/**
 * Ownership transfers offered to this login are looked for above navigation,
 * so the recipient is told wherever they are. Without administration services
 * (the preview) nothing is looked for and the banner stays empty.
 */
function OwnershipOffers({
  admin,
  children,
}: {
  admin: WorkspaceServices['admin'];
  children: ReactNode;
}) {
  if (!admin) return <>{children}</>;
  return (
    <OwnershipTransferOffersProvider adapter={admin.transfers}>
      {children}
    </OwnershipTransferOffersProvider>
  );
}

/**
 * Everything that lives for one login: toasts, server metadata and unread
 * state sit above navigation, so switching server or channel never drops a
 * notice, a live connection or an activity baseline. The order matters: each
 * provider uses the ones above it.
 */
export function SignedIn({
  services,
  readPlatformStatus,
  children,
}: SignedInProps) {
  return (
    <ServicesContext.Provider value={services}>
      <ActionToastProvider>
        <Live gateway={services.live}>
          <ServerMetadataSessionProvider adapter={services.servers}>
            <NotificationSessionProvider
              adapter={services.unread}
              liveAdapter={services.unreadLive}
              canAlert={pageVisible}
            >
              <NotificationLifecycle />
              <OwnershipOffers admin={services.admin}>
                <SocialProviders social={services.social}>
                  <div className="app-frame">
                    <StatusBanner reader={readPlatformStatus} />
                    {children}
                  </div>
                </SocialProviders>
              </OwnershipOffers>
              <ToastHost />
            </NotificationSessionProvider>
          </ServerMetadataSessionProvider>
        </Live>
      </ActionToastProvider>
    </ServicesContext.Provider>
  );
}
