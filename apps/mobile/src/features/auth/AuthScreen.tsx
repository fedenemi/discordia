import type {
  GoogleLoginHandler,
  LoginHandler,
  PasswordRecoveryAdapter,
  PinAccountReference,
  PinLoginHandler,
  RecoveryCredentials,
  RegisterHandler,
} from '@discordia/shared';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from 'react-native';
import Animated, {
  FadeInDown,
  FadeInRight,
  FadeOutLeft,
  LinearTransition,
  ZoomIn,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Logo } from '../../design/Logo';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import {
  canSelectGateway,
  localGatewayAvailable,
  selectedGateway,
} from '../../platform/gatewayEnvironment';
import { GatewaySelector } from './GatewaySelector';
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
  /** An offline saved session must not force the user back to PIN mode. */
  showPasswordFirst?: boolean;
};

function initialView({
  pinAccount,
  resetCredentials,
  showPasswordFirst,
}: AuthScreenProps): AuthView {
  if (resetCredentials) return 'reset';
  return pinAccount && !showPasswordFirst ? 'pin' : 'login';
}

function content(
  props: AuthScreenProps,
  view: AuthView,
  go: (view: AuthView) => void,
  onPasswordStep: (visible: boolean) => void,
) {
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
      onPasswordStep={onPasswordStep}
    />
  );
}

/** The reachability check is advisory and never changes the chosen origin. */
function useLocalGatewayWarning(enabled: boolean) {
  const [localUnavailable, setLocalUnavailable] = useState(false);
  useEffect(() => {
    if (!enabled || selectedGateway !== 'local') return;
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    void localGatewayAvailable(controller.signal)
      .then(available => {
        if (alive) setLocalUnavailable(!available);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      alive = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [enabled]);
  return enabled && localUnavailable;
}

function AuthCard({
  view,
  notice,
  localUnavailable,
  children,
}: {
  view: AuthView;
  notice?: string;
  localUnavailable: boolean;
  children: React.ReactNode;
}) {
  const { colors, radius, spacing, fontSize } = useTheme();
  return (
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
      <FormError message={view === 'login' || view === 'pin' ? notice : undefined} />
      {localUnavailable ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.textMuted }}>
          No pudimos conectar con Local. Revisá el USB y que el servidor esté levantado.
        </Text>
      ) : null}
      <Animated.View
        key={view}
        entering={FadeInRight.duration(180)}
        exiting={FadeOutLeft.duration(120)}
        style={{ gap: spacing.md }}>
        {children}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Keep the server control on the password and registration views only.
 * The inner password form hides it during second-factor or Google challenges.
 */
export function AuthScreen(props: AuthScreenProps) {
  const { colors, spacing } = useTheme();
  const [view, setView] = useState<AuthView>(() => initialView(props));
  const [passwordStep, setPasswordStep] = useState(true);
  const showSelector =
    canSelectGateway && (view === 'register' || (view === 'login' && passwordStep));
  const localUnavailable = useLocalGatewayWarning(showSelector);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={styles.fill}>
        {showSelector ? <GatewaySelector /> : null}
        <KeyboardAvoidingView behavior="padding" style={styles.fill}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.center,
              { padding: spacing.lg, paddingTop: showSelector ? 52 : spacing.lg },
            ]}>
            <Animated.View entering={ZoomIn.springify()}>
              <Logo size={64} />
            </Animated.View>
            <AuthCard
              view={view}
              notice={props.notice}
              localUnavailable={localUnavailable}>
              {content(props, view, setView, setPasswordStep)}
            </AuthCard>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
});
