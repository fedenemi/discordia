import { MotionView } from '../../../components/ui/MotionView';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KeyboardAwareScrollView } from '../../../components/ui/KeyboardAwareScrollView';

import { BrandMark } from './BrandMark';
import { theme } from '../../../components/ui/theme';

export function AuthLayout({
  children,
  subtitle,
  title,
}: Readonly<{ children: ReactNode; subtitle: string; title: string }>) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAwareScrollView contentContainerStyle={styles.scrollContent}>
        <MotionView style={styles.content}>
          <View style={styles.heading}>
            <View style={styles.brandRow}>
              <BrandMark />
              <Text style={styles.brandName}>Discordia</Text>
            </View>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Text style={styles.subtitle}>{subtitle}</Text>
          </View>
          {children}
        </MotionView>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 36,
  },
  content: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    padding: 24,
    borderWidth: 1,
    borderColor: theme.colors.accentBorder,
    borderTopWidth: 3,
    borderRadius: 28,
    backgroundColor: theme.colors.surface,
  },
  heading: {
    alignItems: 'flex-start',
    marginBottom: 32,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 24 },
  brandName: { color: theme.colors.text, fontSize: 17, fontWeight: '700' },
  title: {
    color: theme.colors.text,
    fontSize: 36,
    fontWeight: '800',
    letterSpacing: -1.3,
  },
  subtitle: {
    marginTop: 8,
    color: theme.colors.muted,
    fontSize: 15,
    lineHeight: 23,
  },
});
