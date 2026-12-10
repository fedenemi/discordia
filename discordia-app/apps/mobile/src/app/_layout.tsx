import '../platform/cryptoPolyfill';

import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ThemeProvider, useTheme } from '../design/theme';
import { sessionRefresh } from '../platform/session';

function Screens() {
  const { colors, name } = useTheme();
  return (
    <>
      <StatusBar style={name === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          animation: 'fade',
          contentStyle: { backgroundColor: colors.surface0 },
        }}
      />
    </>
  );
}

/**
 * Root layout: gesture and safe-area roots, the theme, and the token refresh
 * scheduler, which lives here so it runs for the whole process lifetime rather
 * than per screen.
 */
export default function RootLayout() {
  useEffect(() => sessionRefresh.start(), []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <Screens />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
