import type {
  GoogleLoginHandler,
  LoginHandler,
  PasswordRecoveryAdapter,
  PinAccountReference,
  PinLoginHandler,
  RecoveryCredentials,
  RegisterHandler,
} from '@discordia/shared';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet } from 'react-native';
import Animated, {
  FadeInDown,
  FadeInRight,
  FadeOutLeft,
  LinearTransition,
  ZoomIn,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { FormError, LoginView } from './LoginView';
import { PinLoginView } from './PinViews';
import { RecoveryView, ResetView } from './RecoveryViews';
import { RegisterView } from './RegisterView';

export type AuthServices = {
  login: LoginHandler;
  register: RegisterHandler;
  recovery: PasswordRecoveryAdapter;
  loginWithPin: PinLoginHandler;
  /** Absent when no Google client is configured; the button is then hidden. */
  googleLogin?: GoogleLoginHandler;
};

export type AuthView = 'login' | 'register' | 'recovery' | 'reset' | 'pin';

const LEADS: Record<AuthView, string> = {
  login: '¡Qué bueno verte de nuevo!',
  register: 'Creá tu cuenta en un minuto',
  recovery: 'Recuperá el acceso a tu cuenta',
  reset: 'Elegí una contraseña nueva',
  pin: 'Entrá con tu PIN',
};

type AuthScreenProps = {
  services: AuthServices;
  /** The account linked to this device's PIN, when one is saved. */
  pinAccount?: PinAccountReference;
  /** Why sign-in is showing when the session ended on its own (it expired). */
  notice?: string;
  /** Proof read from a recovery link; opens the reset view directly. */
  resetCredentials?: RecoveryCredentials;
};

function initialView({ pinAccount, resetCredentials }: AuthScreenProps): AuthView {
  if (resetCredentials) return 'reset';
  return pinAccount ? 'pin' : 'login';
}

function content(props: AuthScreenProps, view: AuthView, go: (view: AuthView) => void) {
  const { services, pinAccount, resetCredentials } = props;
  if (view === 'register') {
    return <RegisterView register={services.register} onNavigate={go} />;
  }
  if (view === 'recovery') {
    return <RecoveryView adapter={services.recovery} onNavigate={go} />;
  }
  if (view === 'reset' && resetCredentials) {
    return (
      <ResetView
        adapter={services.recovery}
        credentials={resetCredentials}
        onNavigate={go}
      />
    );
  }
  if (view === 'pin' && pinAccount) {
    return (
      <PinLoginView account={pinAccount} login={services.loginWithPin} onNavigate={go} />
    );
  }
  return (
    <LoginView
      login={services.login}
      googleLogin={services.googleLogin}
      pinAvailable={Boolean(pinAccount)}
      onNavigate={go}
    />
  );
}

/**
 * Signed-out frame for touch: logo, card and the switch between sign-in, PIN,
 * registration and recovery. Each view owns one shared form hook, so validation
 * and error text are identical on Web.
 */
export function AuthScreen(props: AuthScreenProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const [view, setView] = useState<AuthView>(() => initialView(props));
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.center, { padding: spacing.lg }]}>
          <Animated.View
            entering={ZoomIn.springify()}
            style={[styles.logo, { backgroundColor: colors.accentMid }]}
          />
          <Animated.View
            entering={FadeInDown.delay(80).springify()}
            layout={LinearTransition.springify().damping(30)}
            style={{
              alignSelf: 'stretch',
              gap: spacing.md,
              marginTop: spacing.lg,
              padding: spacing.lg,
              borderRadius: radius.lg,
              backgroundColor: colors.surface1,
            }}>
            <Text
              accessibilityRole="header"
              style={{
                color: colors.textStrong,
                fontSize: fontSize('display'),
                fontWeight: '800',
              }}>
              Discordia
            </Text>
            <Text style={{ color: colors.textMuted }}>{LEADS[view]}</Text>
            {/* Both ways back in show it: the PIN view is the first one when a PIN is saved. */}
            <FormError
              message={view === 'login' || view === 'pin' ? props.notice : undefined}
            />
            <Animated.View
              key={view}
              entering={FadeInRight.duration(180)}
              exiting={FadeOutLeft.duration(120)}
              style={{ gap: spacing.md }}>
              {content(props, view, setView)}
            </Animated.View>
          </Animated.View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  logo: { width: 64, height: 64, borderRadius: 64 * 0.34 },
});
