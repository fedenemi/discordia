import { useRegisterForm, type RegisterHandler } from '@discordia/shared';
import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import { Button, Field, LinkText } from '../../design/primitives';
import { useTheme } from '../../design/theme';
import type { AuthView } from './AuthScreen';
import { FormError, Links } from './LoginView';

/** Readiness bar: fills as the fields become valid. */
function Progress({ value }: { value: number }) {
  const { colors, radius, motion } = useTheme();
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.set(withSpring(value, motion.spring.smooth));
  }, [motion, progress, value]);
  const fill = useAnimatedStyle(() => ({ width: `${progress.get() * 100}%` }));
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        height: 3,
        borderRadius: radius.pill,
        backgroundColor: colors.surface3,
        overflow: 'hidden',
      }}>
      <Animated.View style={[{ height: 3, backgroundColor: colors.accentMid }, fill]} />
    </View>
  );
}

function RegisterFields({ form }: { form: ReturnType<typeof useRegisterForm> }) {
  return (
    <>
      <Field
        label="Nombre de usuario"
        value={form.values.username}
        onChangeText={value => form.setField('username', value)}
        error={form.errors.username}
        autoCapitalize="none"
        autoComplete="username"
      />
      <Field
        label="Correo electrónico"
        value={form.values.email}
        onChangeText={value => form.setField('email', value)}
        error={form.errors.email}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
      />
      <Field
        label="Contraseña"
        value={form.values.password}
        onChangeText={value => form.setField('password', value)}
        error={form.errors.password}
        autoComplete="new-password"
        secureTextEntry
      />
      <Field
        label="Repetí la contraseña"
        value={form.values.confirmation}
        onChangeText={value => form.setField('confirmation', value)}
        error={form.errors.confirmation}
        autoComplete="new-password"
        secureTextEntry
        onSubmitEditing={() => void form.submit()}
      />
    </>
  );
}

type RegisterViewProps = {
  register: RegisterHandler;
  onNavigate: (view: AuthView) => void;
};

/**
 * Account creation. The shared hook refuses to resend an unchanged failed form,
 * which matters after a gateway timeout: the account may already exist, so the
 * message sends the user to sign in rather than to retry.
 */
export function RegisterView({ register, onNavigate }: RegisterViewProps) {
  const form = useRegisterForm(register, () => undefined);
  return (
    <>
      <Progress value={form.progress} />
      <RegisterFields form={form} />
      <Button
        label="Crear cuenta"
        busy={form.busy}
        disabled={form.retryBlocked}
        onPress={() => void form.submit()}
      />
      <FormError message={form.formError} />
      <Links>
        <LinkText label="Ya tengo una cuenta" onPress={() => onNavigate('login')} />
      </Links>
    </>
  );
}
