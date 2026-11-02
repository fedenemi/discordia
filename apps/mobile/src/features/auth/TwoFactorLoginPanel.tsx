import { useEffect } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import { TOTP_CODE_LENGTH, useLoginForm } from '@discordia/shared';

import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';
import { AuthField } from './components/AuthField';
import { PrimaryButton, StatusMessage, TextLink } from './components/AuthControls';
import { AuthLayout } from './components/AuthLayout';

type LoginForm = ReturnType<typeof useLoginForm>;

export function TwoFactorLoginPanel({ form }: { form: LoginForm }) {
  const flow = form.twoFactor;
  const recoveryAdvice = flow?.recoveryAdvice;
  const challengeVisible = Boolean(flow);
  useEffect(() => {
    if (!challengeVisible) return;
    AccessibilityInfo.announceForAccessibility(
      recoveryAdvice
        ? 'Código de recuperación utilizado. Tu sesión ya está lista.'
        : 'Verificá tu identidad. Completá el segundo factor antes de entrar.',
    );
  }, [challengeVisible, recoveryAdvice]);
  if (!flow) return null;
  if (flow.recoveryAdvice) {
    return (
      <AuthLayout subtitle="Tu sesión ya está lista." title="Código utilizado">
        <Text style={styles.help}>
          Ese código ya no sirve. Guardá los restantes y considerá renovar tu
          configuración 2FA desde Seguridad.
        </Text>
        <PrimaryButton onPress={flow.continueAfterRecovery}>Continuar</PrimaryButton>
      </AuthLayout>
    );
  }

  const totp = flow.method === 'totp';
  return (
    <AuthLayout
      subtitle="Completá el segundo factor antes de entrar."
      title="Verificá tu identidad">
      <View accessibilityRole="radiogroup" style={styles.methods}>
        <FactorChoice
          label="Código de la app"
          selected={totp}
          disabled={flow.busy}
          onPress={() => flow.setMethod('totp')}
        />
        <FactorChoice
          label="Código de recuperación"
          selected={!totp}
          disabled={flow.busy}
          onPress={() => flow.setMethod('recovery')}
        />
      </View>
      <AuthField
        autoCapitalize={totp ? 'none' : 'characters'}
        autoComplete={totp ? 'one-time-code' : 'off'}
        disabled={flow.busy}
        error={flow.error}
        keyboardType={totp ? 'number-pad' : 'default'}
        label={totp ? 'Código de seis dígitos' : 'Código de recuperación'}
        maxLength={totp ? TOTP_CODE_LENGTH : 64}
        onChangeText={flow.setCode}
        textContentType={totp ? 'oneTimeCode' : 'none'}
        value={flow.code}
      />
      <StatusMessage>{form.formError}</StatusMessage>
      <PrimaryButton
        busy={flow.busy}
        busyLabel="Verificando…"
        onPress={() => void flow.submit()}>
        Verificar y entrar
      </PrimaryButton>
      <View style={styles.cancel}>
        <TextLink disabled={flow.busy} onPress={() => flow.cancel()} role="button">
          Volver al ingreso con contraseña
        </TextLink>
      </View>
    </AuthLayout>
  );
}

function FactorChoice({
  disabled,
  label,
  onPress,
  selected,
}: {
  disabled: boolean;
  label: string;
  onPress: () => void;
  selected: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        selected && styles.choiceSelected,
        pressed && !disabled && styles.choicePressed,
        disabled && styles.disabled,
      ]}>
      <View style={[styles.radio, selected && styles.radioSelected]} />
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  methods: { gap: 10, marginBottom: 18 },
  choice: {
    alignItems: 'center',
    backgroundColor: theme.colors.input,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  choiceSelected: { borderColor: theme.colors.brand },
  choicePressed: { opacity: 0.82 },
  disabled: { opacity: 0.6 },
  radio: {
    borderColor: '#AEB2C8',
    borderRadius: 10,
    borderWidth: 2,
    height: 20,
    width: 20,
  },
  radioSelected: { borderColor: '#ABA8FF', borderWidth: 6 },
  choiceText: { color: theme.colors.text, fontSize: 16 },
  help: { color: theme.colors.muted, fontSize: 16, lineHeight: 24 },
  cancel: { alignItems: 'center', marginTop: 8 },
});
