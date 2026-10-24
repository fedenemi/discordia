import { useActionToasts, useUserBlock } from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Sheet } from '../../components/ui/Sheet';
import { theme } from '../../components/ui/theme';
import { ServerButton } from '../servers/ServerControls';

export type UserBlockTarget = Readonly<{
  userId: string;
  name: string;
}>;

export function UserBlockSheet({
  target,
  close,
  changed,
}: {
  target: UserBlockTarget;
  close: () => void;
  changed?: (blocked: boolean) => void;
}) {
  const publish = useActionToasts()?.publish;
  const state = useUserBlock(target.userId);
  const pending = state.phase === 'pending';
  const ready =
    (state.phase === 'ready' || state.phase === 'pending') && state.blocked !== null;
  const desired = ready ? !state.blocked : null;
  useEffect(() => {
    if (state.phase === 'idle') void state.inspect();
  }, [state]);

  async function confirm() {
    if (desired === null) return;
    const result = desired ? await state.block() : await state.unblock();
    if (result.confirmed && result.blocked === desired) {
      publish?.(
        desired
          ? 'Usuario bloqueado correctamente.'
          : 'Usuario desbloqueado correctamente.',
      );
      changed?.(desired);
      close();
    }
  }

  const title = ready
    ? state.blocked
      ? `Desbloquear a ${target.name}`
      : `Bloquear a ${target.name}`
    : `Contacto privado con ${target.name}`;
  return (
    <Sheet title={title} close={close} locked={pending}>
      <Text style={styles.copy} accessibilityLiveRegion="polite">
        {ready && state.blocked
          ? 'Podrá volver a enviarte mensajes directos e iniciar llamadas privadas.'
          : ready
            ? 'No podrá enviarte nuevos mensajes directos ni iniciar llamadas privadas. El historial anterior se conserva.'
            : 'Estamos comprobando el estado confirmado por Users.'}
      </Text>
      {ready && !state.blocked && (
        <Text style={styles.scope}>Los mensajes y canales de servidores no cambian.</Text>
      )}
      {Boolean(state.error) && <ActionToast message={state.error} />}
      <View style={styles.actions}>
        <ServerButton title="Cancelar" disabled={pending} onPress={close} />
        {ready && (
          <ServerButton
            title={pending ? 'Confirmando…' : state.blocked ? 'Desbloquear' : 'Bloquear'}
            destructive={!state.blocked}
            disabled={pending}
            onPress={() => void confirm()}
          />
        )}
        {!ready && state.phase !== 'loading' && state.phase !== 'pending' && (
          <ServerButton title="Comprobar estado" onPress={() => void state.inspect()} />
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  copy: { color: theme.colors.text, fontSize: 15, lineHeight: 22 },
  scope: { color: theme.colors.muted, fontSize: 14, lineHeight: 21 },
  error: { color: theme.colors.danger, fontSize: 14, lineHeight: 21 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
  },
});
