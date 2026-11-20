import {
  ActionToastProvider,
  DirectMessagesProvider,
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
 * Connects the notification session to the page lifecycle: a hidden tab stops
 * live work, a visible one resumes it, and regaining focus re-checks unread
 * state that may have changed in another tab.
 */
function NotificationLifecycle() {
  const { suspend, resume, focus } = useNotificationSession();
  useEffect(() => {
    const onVisibility = () => (pageVisible() ? resume() : suspend());
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', focus);
    };
  }, [suspend, resume, focus]);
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

/** Direct messages stop live work while the tab is hidden. */
function bindDirects(owner: DirectSession) {
  const visible = () => (pageVisible() ? owner.resume() : owner.suspend());
  document.addEventListener('visibilitychange', visible);
  return () => document.removeEventListener('visibilitychange', visible);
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
        <ServerMetadataSessionProvider adapter={services.servers}>
          <NotificationSessionProvider
            adapter={services.unread}
            liveAdapter={services.unreadLive}
            canAlert={pageVisible}
          >
            <NotificationLifecycle />
            <SocialProviders social={services.social}>
              <div className="app-frame">
                <StatusBanner reader={readPlatformStatus} />
                {children}
              </div>
            </SocialProviders>
            <ToastHost />
          </NotificationSessionProvider>
        </ServerMetadataSessionProvider>
      </ActionToastProvider>
    </ServicesContext.Provider>
  );
}
