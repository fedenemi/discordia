import { MobilePlatformStatus } from '../features/platformStatus/PlatformStatus';
import { LiveConnectionBanner } from '../features/live/LiveConnectionBanner';
import { PublicProfileProvider } from '../features/profile/ConnectedPublicProfile';
import {
  bindMobilePresenceLifecycle,
  MobilePresenceActivity,
} from '../core/MobilePresence';
import { MobilePrivateCalls } from '../features/privateCalls/PrivateCalls';
import { randomUUID } from 'expo-crypto';
import { bindMobileDirectLifecycle } from '../features/directMessages/DirectSession';
import { openNativeSocket } from '../core/mobileChannelMessagesAdapter';
import { loadMobileConfig } from '../core/config';
import { MobileProfileLifecycle } from '../core/MobileProfileLifecycle';
import { MotionPreference } from '../components/ui/motion';
import { ToastProvider } from '../components/ui/ActionToast';
import { MotionStack } from '../components/ui/MotionStack';
import {
  RegistrationEnergyProvider,
  useRegistrationDashboardReveal,
} from '../features/auth/RegistrationEnergy';
import { usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  useSessionRestoration,
  createGatewayPlatformStatusReader,
  createLiveGateway,
  LiveGatewayProvider,
  LiveProfileRefresh,
  PresenceProvider,
  createGatewayPresenceAdapter,
  createGatewayPublicProfileAdapter,
  createGatewayDirectAdapter,
  createGatewayProfileSummariesReader,
  DirectMessagesProvider,
  NotificationSessionProvider,
  ServerMetadataSessionProvider,
  UserBlocksProvider,
} from '@discordia/shared';

import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { mobileUnreadAdapter } from '../core/mobileUnreadAdapter';
import { mobileUnreadLiveAdapter } from '../core/mobileUnreadLiveAdapter';
import { MobileUnreadLifecycle } from '../core/MobileUnreadLifecycle';
import { ServerDeletionWorkspace } from '../features/servers/ServerDeletion';
import { mobileServersAdapter } from '../core/mobileServersAdapter';
import { MobileServerMetadataLifecycle } from '../core/MobileServerMetadataLifecycle';
import { MobilePushNotifications } from '../features/notifications/MobilePushNotifications';
import { mobileUserBlocksAdapter } from '../core/mobileUserBlocksAdapter';

const { apiBaseUrl } = loadMobileConfig();
const platformStatusReader = createGatewayPlatformStatusReader(apiBaseUrl);
const liveGateway = createLiveGateway(apiBaseUrl, openNativeSocket);
const presenceAdapter = createGatewayPresenceAdapter(apiBaseUrl, openNativeSocket);
const directAdapter = createGatewayDirectAdapter(apiBaseUrl, openNativeSocket);
const publicProfileAdapter = createGatewayPublicProfileAdapter({ apiBaseUrl });
const directNames = createGatewayProfileSummariesReader(apiBaseUrl);

export default function RootLayout() {
  const { status, retry } = useSessionRestoration(mobileGatewaySession.restore);
  const routeKey = usePathname();

  if (status !== 'ready') {
    return (
      <View accessibilityLiveRegion="polite" style={styles.loading}>
        {status === 'restoring' ? (
          <>
            <ActivityIndicator color="#ABA8FF" size="large" />
            <Text style={styles.loadingText}>Restaurando sesión…</Text>
          </>
        ) : (
          <>
            <Text style={styles.loadingText}>No pudimos comprobar tu sesión</Text>
            <Text style={styles.loadingText}>
              Revisá tu conexión e intentá nuevamente.
            </Text>
            <Pressable accessibilityRole="button" onPress={retry} style={styles.retry}>
              <Text style={styles.loadingText}>Reintentar</Text>
            </Pressable>
          </>
        )}
        <StatusBar style="light" />
      </View>
    );
  }

  return (
    <MotionPreference>
      <ToastProvider>
        <LiveGatewayProvider gateway={liveGateway}>
          <PresenceProvider
            adapter={presenceAdapter}
            createId={randomUUID}
            bindLifecycle={bindMobilePresenceLifecycle}>
            <PublicProfileProvider adapter={publicProfileAdapter} routeKey={routeKey}>
              <MobilePresenceActivity>
                <ServerMetadataSessionProvider adapter={mobileServersAdapter}>
                  <MobileServerMetadataLifecycle />
                  <MobileProfileLifecycle />
                  <LiveProfileRefresh />
                  <NotificationSessionProvider
                    adapter={mobileUnreadAdapter}
                    canAlert={() => AppState.currentState === 'active'}
                    liveAdapter={mobileUnreadLiveAdapter}>
                    <UserBlocksProvider adapter={mobileUserBlocksAdapter}>
                      <MobileUnreadLifecycle />
                      <ServerDeletionWorkspace>
                        <DirectMessagesProvider
                          adapter={directAdapter}
                          names={directNames}
                          createId={randomUUID}
                          bindLifecycle={bindMobileDirectLifecycle}>
                          <RegistrationEnergyProvider>
                            <MobilePrivateCalls base={apiBaseUrl} names={directNames}>
                              <RegistrationNavigation />
                            </MobilePrivateCalls>
                          </RegistrationEnergyProvider>
                          {/* After navigation so a cold-start tap replaces the initial redirect. */}
                          <MobilePushNotifications />
                        </DirectMessagesProvider>
                      </ServerDeletionWorkspace>
                    </UserBlocksProvider>
                    <StatusBar style="light" />
                  </NotificationSessionProvider>
                </ServerMetadataSessionProvider>
              </MobilePresenceActivity>
            </PublicProfileProvider>
          </PresenceProvider>
        </LiveGatewayProvider>
      </ToastProvider>
    </MotionPreference>
  );
}

/** Retire the one-time dashboard choreography when another route takes over. */
function RegistrationNavigation() {
  const path = usePathname();
  const { phase, cancel } = useRegistrationDashboardReveal();
  useEffect(() => {
    if (phase !== 'idle' && path !== '/register' && path !== '/home') cancel();
  }, [path, phase, cancel]);
  return (
    <View style={{ flex: 1 }}>
      <LiveConnectionBanner />
      <MobilePlatformStatus reader={platformStatusReader} />
      <MotionStack />
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    alignItems: 'center',
    backgroundColor: '#101018',
    flex: 1,
    gap: 14,
    padding: 24,
    justifyContent: 'center',
  },
  retry: {
    backgroundColor: '#51487A',
    borderRadius: 12,
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  loadingText: {
    color: '#E9E8F2',
    fontSize: 16,
    textAlign: 'center',
  },
});
