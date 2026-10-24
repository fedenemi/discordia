import {
  useActionToasts,
  InvitationJoinError,
  type InvitationRedemption,
} from '@discordia/shared';
import { theme } from '../../components/ui/theme';
import { useEffect, useRef, useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';

import { AuthLayout } from '../auth/components/AuthLayout';
import { PrimaryButton, StatusMessage, TextLink } from '../auth/components/AuthControls';

type Props = Readonly<{
  token?: string;
  loginKey?: string;
  redeem: InvitationRedemption;
  onJoined: (serverId: string) => void;
  onCancel: () => void;
  onLogin: () => void;
  onSessionExpired: () => void;
  onRegister: () => void;
}>;

/** The native route confirms membership explicitly. Its secret remains in
 * process memory across login; Servers owns invitation validity and bans.
 */
export function JoinInvitationScreen(props: Props) {
  if (!props.token) {
    return (
      <AuthLayout
        title="Invitación no válida"
        subtitle="El enlace está incompleto o ya no está disponible.">
        <PrimaryButton onPress={props.onCancel}>Continuar</PrimaryButton>
      </AuthLayout>
    );
  }
  if (!props.loginKey) {
    return (
      <AuthLayout
        title="Unirte a un servidor"
        subtitle="Iniciá sesión para confirmar tu ingreso.">
        <PrimaryButton onPress={props.onLogin}>Iniciar sesión</PrimaryButton>
        <View style={styles.links}>
          <TextLink onPress={props.onRegister}>Crear cuenta</TextLink>
          <TextLink onPress={props.onCancel}>Cancelar invitación</TextLink>
        </View>
      </AuthLayout>
    );
  }
  return <ConfirmInvitation {...props} token={props.token} loginKey={props.loginKey} />;
}

/** Aborting a stale screen hides its result but cannot undo a join that Servers
 * already committed. The uncertain message makes that boundary visible.
 */
function useJoinAttempt({
  token,
  loginKey,
  redeem,
  onJoined,
}: Props & { token: string; loginKey: string }) {
  const publish = useActionToasts()?.publish;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<InvitationJoinError>();
  const pending = useRef(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), [token, loginKey]);
  async function join() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await redeem(token, controller.signal);
      if (!controller.signal.aborted) {
        publish?.('Te uniste al servidor correctamente.');
        onJoined(result.serverId);
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof InvitationJoinError
            ? reason
            : new InvitationJoinError('uncertain'),
        );
    } finally {
      pending.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, join };
}

function ConfirmInvitation(props: Props & { token: string; loginKey: string }) {
  const { busy, error, join } = useJoinAttempt(props);
  return (
    <AuthLayout
      title="Unirte a un servidor"
      subtitle="Confirmá para entrar con esta invitación.">
      <Text style={styles.explanation}>Abrir un enlace no te une automáticamente.</Text>
      <StatusMessage>{error?.message}</StatusMessage>
      <PrimaryButton busy={busy} busyLabel="Uniéndote…" onPress={() => void join()}>
        Confirmar ingreso
      </PrimaryButton>
      <View style={styles.links}>
        {error?.code === 'session_expired' && (
          <TextLink onPress={props.onSessionExpired}>Iniciar sesión</TextLink>
        )}
        {error?.code === 'uncertain' && (
          <TextLink onPress={props.onCancel}>Ver Mis servidores</TextLink>
        )}
        <TextLink
          onPress={() => {
            if (!busy) props.onCancel();
          }}>
          Cancelar
        </TextLink>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  explanation: {
    color: theme.colors.muted,
    fontSize: 14,
    marginBottom: 12,
    textAlign: 'center',
  },
  links: { alignItems: 'center', gap: 8, marginTop: 16 },
});
