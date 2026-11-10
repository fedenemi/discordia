import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  createTwoFactorQrMatrix,
  TOTP_CODE_LENGTH,
  useTwoFactorManagement,
  type QrMatrix,
  type TwoFactorAdapter,
} from '@discordia/shared';

import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';

type Props = Readonly<{
  adapter?: TwoFactorAdapter;
  sessionKey?: string;
}>;

function ActionButton({
  title,
  onPress,
  disabled = false,
  danger = false,
  primary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary && styles.primary,
        danger && styles.danger,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
      ]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function QrCode({ matrix }: { matrix: QrMatrix }) {
  const runs = useMemo(
    () =>
      matrix.modules.flatMap((row, y) => {
        const result: { x: number; width: number; y: number }[] = [];
        let start = -1;
        row.forEach((dark, x) => {
          if (dark && start < 0) start = x;
          if (start >= 0 && (!dark || x === row.length - 1)) {
            const end = dark && x === row.length - 1 ? x + 1 : x;
            result.push({ x: start, width: end - start, y });
            start = -1;
          }
        });
        return result;
      }),
    [matrix],
  );
  return (
    <View
      accessible
      accessibilityLabel="Código QR para configurar la aplicación autenticadora"
      style={styles.qrQuiet}>
      <View importantForAccessibility="no-hide-descendants" style={styles.qrCore}>
        {runs.map(run => (
          <View
            key={`${run.x}:${run.y}`}
            style={[
              styles.qrRun,
              {
                height: `${100 / matrix.size}%`,
                left: `${(run.x / matrix.size) * 100}%`,
                top: `${(run.y / matrix.size) * 100}%`,
                width: `${(run.width / matrix.size) * 100}%`,
              },
            ]}
          />
        ))}
      </View>
    </View>
  );
}

function Setup({ flow }: { flow: ReturnType<typeof useTwoFactorManagement> }) {
  const [code, setCode] = useState('');
  const enrollment = flow.enrollment!;
  const matrix = useMemo(
    () => createTwoFactorQrMatrix(enrollment.provisioningUri),
    [enrollment.provisioningUri],
  );
  return (
    <View accessibilityLabel="Configurar autenticación en dos pasos" style={styles.step}>
      <Text accessibilityRole="header" style={styles.heading}>
        Vinculá tu app autenticadora
      </Text>
      <Text style={styles.help}>
        Escaneá el QR o ingresá la clave manual en la misma aplicación.
      </Text>
      <QrCode matrix={matrix} />
      <Text style={styles.label}>Clave manual</Text>
      <Text
        selectable
        accessibilityLabel="Clave manual de autenticación"
        style={styles.code}>
        {enrollment.manualKey}
      </Text>
      <Text style={styles.label}>Código de seis dígitos</Text>
      <TextInput
        accessibilityLabel="Código de seis dígitos"
        autoComplete="one-time-code"
        editable={!flow.busy}
        keyboardType="number-pad"
        maxLength={TOTP_CODE_LENGTH}
        onChangeText={setCode}
        style={styles.input}
        textContentType="oneTimeCode"
        value={code}
      />
      {flow.actionError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {flow.actionError}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <ActionButton title="Cancelar" disabled={flow.busy} onPress={flow.cancelSetup} />
        <ActionButton
          title={flow.busy ? 'Confirmando…' : 'Confirmar activación'}
          disabled={flow.busy}
          primary
          onPress={() => void flow.confirm(code)}
        />
      </View>
    </View>
  );
}

function RecoveryCodes({
  codes,
  acknowledge,
}: {
  codes: readonly string[];
  acknowledge: () => void;
}) {
  return (
    <View accessibilityLabel="Códigos de recuperación" style={styles.step}>
      <Text accessibilityRole="header" style={styles.heading}>
        Guardá tus códigos de recuperación
      </Text>
      <Text accessibilityRole="alert" style={styles.warning}>
        Se muestran una sola vez. Guardalos ahora fuera de Discordia; cada código sirve
        para un único acceso.
      </Text>
      <View style={styles.codeList}>
        {codes.map(code => (
          <Text key={code} selectable style={styles.code}>
            {code}
          </Text>
        ))}
      </View>
      <ActionButton title="Ya los guardé" primary onPress={acknowledge} />
    </View>
  );
}

function ReadySettings({ flow }: { flow: ReturnType<typeof useTwoFactorManagement> }) {
  const [disabling, setDisabling] = useState(false);
  const [password, setPassword] = useState('');

  if (flow.state.status !== 'ready') return null;
  return (
    <View accessibilityLabel="Autenticación en dos pasos" style={styles.step}>
      <Text accessibilityRole="header" style={styles.heading}>
        Autenticación en dos pasos
      </Text>
      <Text style={styles.help}>
        Estado: {flow.state.value.enabled ? 'Activa' : 'Desactivada'}
      </Text>
      {flow.actionError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {flow.actionError}
        </Text>
      ) : null}
      {flow.state.value.enabled ? (
        disabling ? (
          <View style={styles.step}>
            <Text style={styles.help}>
              Confirmá la desactivación con tu contraseña actual.
            </Text>
            <Text style={styles.label}>Contraseña actual</Text>
            <TextInput
              accessibilityLabel="Contraseña actual para desactivar 2FA"
              autoComplete="current-password"
              editable={!flow.busy}
              onChangeText={setPassword}
              secureTextEntry
              style={styles.input}
              textContentType="password"
              value={password}
            />
            <View style={styles.actions}>
              <ActionButton
                title="Cancelar"
                disabled={flow.busy}
                onPress={() => {
                  setDisabling(false);
                  setPassword('');
                }}
              />
              <ActionButton
                danger
                disabled={flow.busy}
                title={flow.busy ? 'Desactivando…' : 'Desactivar 2FA'}
                onPress={() => void flow.disable(password)}
              />
            </View>
          </View>
        ) : (
          <ActionButton title="Desactivar 2FA" onPress={() => setDisabling(true)} />
        )
      ) : (
        <ActionButton
          primary
          disabled={flow.busy}
          title={flow.busy ? 'Preparando…' : 'Activar 2FA'}
          onPress={() => void flow.start()}
        />
      )}
    </View>
  );
}

export function TwoFactorSettings({ adapter, sessionKey }: Props) {
  const flow = useTwoFactorManagement(adapter, sessionKey);

  if (flow.state.status === 'loading') {
    return (
      <Text accessibilityLiveRegion="polite" style={styles.help}>
        Consultando autenticación en dos pasos…
      </Text>
    );
  }
  if (flow.state.status === 'error') {
    return (
      <View style={styles.step}>
        <Text accessibilityRole="alert" style={styles.error}>
          {flow.state.message}
        </Text>
        <ActionButton title="Reintentar" onPress={() => void flow.retry()} />
      </View>
    );
  }
  if (flow.recoveryCodes) {
    return (
      <RecoveryCodes
        codes={flow.recoveryCodes}
        acknowledge={flow.acknowledgeRecoveryCodes}
      />
    );
  }
  if (flow.enrollment) return <Setup flow={flow} />;
  return (
    <ReadySettings
      key={`${sessionKey}:${flow.state.value.enabled}:${flow.state.value.confirmedAt ?? ''}`}
      flow={flow}
    />
  );
}

const styles = StyleSheet.create({
  step: { gap: 12 },
  heading: { color: theme.colors.text, fontSize: 16, fontWeight: '800' },
  help: { color: theme.colors.muted, fontSize: 15, lineHeight: 22 },
  warning: { color: '#FFD0A6', fontSize: 15, lineHeight: 22 },
  label: { color: theme.colors.muted, fontSize: 14, fontWeight: '700' },
  input: {
    backgroundColor: theme.colors.input,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    color: theme.colors.text,
    fontSize: 16,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  code: {
    color: theme.colors.text,
    fontFamily: 'monospace',
    fontSize: 15,
    lineHeight: 22,
  },
  codeList: {
    backgroundColor: theme.colors.input,
    borderRadius: theme.radius.control,
    gap: 7,
    padding: 14,
  },
  qrQuiet: {
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    height: 240,
    padding: 20,
    width: 240,
  },
  qrCore: { backgroundColor: '#FFFFFF', flex: 1, position: 'relative' },
  qrRun: { backgroundColor: '#080A12', position: 'absolute' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  button: {
    alignItems: 'center',
    backgroundColor: theme.colors.raised,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    flexGrow: 1,
    justifyContent: 'center',
    minHeight: 48,
    minWidth: 136,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  primary: { backgroundColor: theme.colors.action, borderColor: theme.colors.action },
  danger: { backgroundColor: '#522832', borderColor: '#8D4651' },
  disabled: { opacity: 0.6 },
  pressed: { opacity: 0.82 },
  buttonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  error: { color: '#FFB5BE', fontSize: 15, lineHeight: 22 },
});
