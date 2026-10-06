import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { clearActiveSession, NotificationSessionProvider } from '@discordia/shared';

import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { mobileUnreadAdapter } from '../core/mobileUnreadAdapter';
import { mobileUnreadLiveAdapter } from '../core/mobileUnreadLiveAdapter';
import { MobileUnreadLifecycle } from '../core/MobileUnreadLifecycle';

export default function RootLayout() {
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    void mobileGatewaySession
      .restore()
      .catch(() => clearActiveSession())
      .finally(() => {
        if (mounted) setSessionReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  if (!sessionReady) {
    return (
      <View accessibilityLiveRegion="polite" style={styles.loading}>
        <ActivityIndicator color="#ABA8FF" size="large" />
        <Text style={styles.loadingText}>Restaurando sesión…</Text>
        <StatusBar style="light" />
      </View>
    );
  }

  return (
    <NotificationSessionProvider
      adapter={mobileUnreadAdapter}
      liveAdapter={mobileUnreadLiveAdapter}>
      <MobileUnreadLifecycle />
      <Stack screenOptions={{ headerShown: false }} />
      <StatusBar style="light" />
    </NotificationSessionProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    alignItems: 'center',
    backgroundColor: '#101018',
    flex: 1,
    gap: 14,
    justifyContent: 'center',
  },
  loadingText: {
    color: '#E9E8F2',
    fontSize: 16,
  },
});
