import {
  createTwoFactorQrMatrix,
  useAuthSession,
  useTwoFactorManagement,
  useUserBlock,
  useUserBlockList,
  useUserBlockNames,
  type TotpEnrollment,
  type UserBlock,
} from '@discordia/shared';
import * as Clipboard from 'expo-clipboard';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { Button, Field, LinkText, Skeleton } from '../../design/primitives';
import { monoFamily, Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { readProfileNames, twoFactorAdapter } from '../../platform/services';

type TwoFactor = ReturnType<typeof useTwoFactorManagement>;

const QR_SIDE = 208;

/**
 * The provisioning QR drawn with plain views, one run of dark modules per
 * view. It is rendered on-device from the URI: the secret is never sent to an
 * image service. Black on white regardless of theme, because scanners need
 * that contrast.
 */
function QrCode({ uri }: { uri: string }) {
  const matrix = useMemo(() => createTwoFactorQrMatrix(uri), [uri]);
  const cell = QR_SIDE / matrix.size;
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Código QR para tu app de autenticación"
      style={{ alignSelf: 'center', padding: 12, backgroundColor: '#fff' }}>
      {matrix.modules.map((row, y) => (
        <View key={y} style={{ flexDirection: 'row', height: cell }}>
          {row.map((dark, x) => (
            <View
              key={x}
              style={{
                width: cell,
                height: cell,
                backgroundColor: dark ? '#000' : '#fff',
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

type SetupProps = { flow: TwoFactor; enrollment: TotpEnrollment };

/** Scan or type the key, then prove it with a code from the app. */
function Setup({ flow, enrollment }: SetupProps) {
  const { colors, spacing } = useTheme();
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ gap: spacing.md }}>
      <QrCode uri={enrollment.provisioningUri} />
      <Text
        selectable
        style={{ color: colors.textStrong, fontFamily: monoFamily, textAlign: 'center' }}>
        {enrollment.manualKey}
      </Text>
      <LinkText
        label={copied ? 'Clave copiada' : 'Copiar clave'}
        onPress={() =>
          void Clipboard.setStringAsync(enrollment.manualKey).then(() => setCopied(true))
        }
      />
      <Field
        label="Código de 6 dígitos"
        value={code}
        onChangeText={setCode}
        keyboardType="number-pad"
        maxLength={6}
        autoComplete="one-time-code"
      />
      <Button label="Activar" busy={flow.busy} onPress={() => void flow.confirm(code)} />
      <LinkText label="Cancelar" onPress={flow.cancelSetup} />
    </View>
  );
}

/**
 * Recovery codes are shown exactly once, when two-step verification is
 * enabled. They leave the screen only after the user confirms having saved
 * them, because they cannot be read again.
 */
function RecoveryCodes({ flow, codes }: { flow: TwoFactor; codes: readonly string[] }) {
  const { colors, spacing } = useTheme();
  return (
    <View style={{ gap: spacing.md }}>
      <Text style={{ color: colors.text }}>
        Guardá estos códigos en un lugar seguro. Cada uno sirve una sola vez si perdés tu
        app de autenticación, y no los vamos a mostrar de nuevo.
      </Text>
      <Text selectable style={{ color: colors.textStrong, fontFamily: monoFamily }}>
        {codes.join('\n')}
      </Text>
      <LinkText
        label="Copiar códigos"
        onPress={() => void Clipboard.setStringAsync(codes.join('\n'))}
      />
      <Button label="Ya los guardé" onPress={flow.acknowledgeRecoveryCodes} />
    </View>
  );
}

function Disable({ flow }: { flow: TwoFactor }) {
  const { colors, spacing } = useTheme();
  const [password, setPassword] = useState('');
  return (
    <View style={{ gap: spacing.md }}>
      <Text style={{ color: colors.text }}>
        La verificación en dos pasos está activa.
      </Text>
      <Field
        label="Contraseña actual"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
      />
      <Button
        variant="danger"
        label="Desactivar"
        busy={flow.busy}
        onPress={() => void flow.disable(password)}
      />
    </View>
  );
}

/**
 * Two-step verification management. The enrolment secret and the recovery
 * codes live only in the mounted hook; closing the sheet discards them.
 */
export function TwoFactorSection() {
  const { colors, spacing } = useTheme();
  const { session } = useAuthSession();
  const key = session && `${session.identity.userId}:${session.identity.sessionId}`;
  const flow = useTwoFactorManagement(twoFactorAdapter, key || undefined);

  function content() {
    if (flow.recoveryCodes)
      return <RecoveryCodes flow={flow} codes={flow.recoveryCodes} />;
    if (flow.enrollment) return <Setup flow={flow} enrollment={flow.enrollment} />;
    if (flow.state.status === 'loading') return <Skeleton height={40} />;
    if (flow.state.status === 'error') {
      return (
        <>
          <Text style={{ color: colors.danger }}>{flow.state.message}</Text>
          <Button variant="ghost" label="Reintentar" onPress={() => void flow.retry()} />
        </>
      );
    }
    if (flow.state.value.enabled) return <Disable flow={flow} />;
    return (
      <>
        <Text style={{ color: colors.text }}>
          Pedí un código de tu app de autenticación además de la contraseña al iniciar
          sesión.
        </Text>
        <Button label="Configurar" busy={flow.busy} onPress={() => void flow.start()} />
      </>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      {content()}
      {flow.actionError ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {flow.actionError}
        </Text>
      ) : null}
    </View>
  );
}

function BlockedRow({ block, name }: { block: UserBlock; name?: string }) {
  const { colors, spacing } = useTheme();
  const state = useUserBlock(block.userId);
  const busy = state.phase === 'pending' || state.phase === 'loading';
  return (
    <View style={{ gap: spacing.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <Text numberOfLines={1} style={{ flex: 1, color: colors.textStrong }}>
          {name ?? block.userId}
        </Text>
        <Button
          variant="ghost"
          label={state.phase === 'uncertain' ? 'Comprobar' : 'Desbloquear'}
          busy={busy}
          onPress={() =>
            void (state.phase === 'uncertain' ? state.inspect() : state.unblock())
          }
        />
      </View>
      {state.error ? <Text style={{ color: colors.danger }}>{state.error}</Text> : null}
    </View>
  );
}

/**
 * People the user blocked. Names are best-effort: when they cannot be read the
 * list shows ids, so a block can always be found and reversed.
 */
export function BlockedUsersSection() {
  const { colors, spacing } = useTheme();
  const list = useUserBlockList();
  const names = useUserBlockNames(list.blocks, readProfileNames);
  if (list.loading && !list.loaded) return <Skeleton height={40} />;
  return (
    <View style={{ gap: spacing.md }}>
      {list.blocks.map(block => (
        <BlockedRow
          key={block.userId}
          block={block}
          name={names.names.get(block.userId)}
        />
      ))}
      {list.loaded && list.blocks.length === 0 ? (
        <Text style={{ color: colors.textFaint }}>No bloqueaste a nadie.</Text>
      ) : null}
      {list.error ? (
        <Button variant="ghost" label="Reintentar" onPress={() => void list.refresh()} />
      ) : null}
      {list.error ? <Text style={{ color: colors.danger }}>{list.error}</Text> : null}
      {list.nextCursor ? (
        <Button
          variant="ghost"
          label="Ver más"
          busy={list.loadingMore}
          onPress={() => void list.loadMore()}
        />
      ) : null}
    </View>
  );
}
