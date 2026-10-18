import { MotionModal as Modal } from '../../components/ui/MotionModal';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useServerModeration, type NamedServerBan } from '@discordia/shared';
import { ServerButton } from './ServerControls';

type State = ReturnType<typeof useServerModeration>;
const styles = StyleSheet.create({
  panel: { padding: 20, gap: 14, backgroundColor: '#1b1b29', flexGrow: 1 },
  row: { gap: 8, paddingVertical: 12 },
  text: { color: '#f5f5fa', flexShrink: 1 },
  title: { color: '#f5f5fa', fontSize: 20, fontWeight: 'bold' },
  error: { color: '#ffb5be' },
});

/** Native route focus and foreground restoration trigger only catalog reads.
 * The initial visible read belongs to Shared, so first focus is not duplicated.
 */
export function useBanCatalogFocus(visible: boolean, refresh: () => Promise<void>) {
  const focused = useRef(false);
  const current = useRef({ visible, refresh });
  useEffect(() => {
    current.current = { visible, refresh };
  }, [visible, refresh]);
  useFocusEffect(
    useCallback(() => {
      if (focused.current && current.current.visible) void current.current.refresh();
      focused.current = true;
    }, []),
  );
  useEffect(() => {
    if (!visible) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [visible, refresh]);
}

export function BanCatalog({ state }: { state: State }) {
  const bans = state.bans;
  const locked = state.revoke.busy || state.revoke.uncertain;
  return (
    <View style={styles.row}>
      <Text accessibilityRole="header" style={styles.title}>
        Baneos activos
      </Text>
      <CatalogFeedback state={state} />
      <ServerButton
        title="Actualizar baneos"
        disabled={bans.loading || state.revoke.busy}
        onPress={() => void bans.refresh()}
      />
      {bans.namesError && (
        <ServerButton
          title="Reintentar nombres"
          disabled={bans.loading}
          onPress={() => void bans.retryNames()}
        />
      )}
      {bans.bans.map(ban => (
        <View key={ban.id} style={styles.row}>
          <BanIdentity ban={ban} />
          <ServerButton
            title="Revocar"
            accessibilityLabel={`Revocar baneo de ${ban.displayName ?? ban.userId}`}
            disabled={locked || bans.loading || bans.stale}
            onPress={() => state.revoke.select(ban)}
          />
        </View>
      ))}
      <CatalogPaging state={state} locked={locked} />
      {Boolean(state.revoke.notice) && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {state.revoke.notice}
        </Text>
      )}
    </View>
  );
}

function BanIdentity({ ban }: { ban: NamedServerBan }) {
  return (
    <View style={styles.row}>
      <Text style={styles.title}>{ban.displayName ?? 'Nombre no encontrado'}</Text>
      <Text selectable style={styles.text}>
        {ban.userId}
      </Text>
      <Text style={styles.text}>Motivo: {ban.reason ?? 'Sin motivo registrado'}</Text>
      <Text style={styles.text}>
        Fecha: {new Date(ban.createdAt).toLocaleString('es-AR')}
      </Text>
    </View>
  );
}

/** Back cancels before dispatch; an uncertain write can only collapse its view.
 * Shared remains mounted and retains the exact ban ID for explicit retry.
 */
export function RevokeBanModal({
  state,
  visible,
  closePanel,
}: {
  state: State;
  visible: boolean;
  closePanel: () => void;
}) {
  const revoke = state.revoke;
  const back = () => {
    if (revoke.busy) return;
    if (revoke.uncertain) closePanel();
    else revoke.cancel();
  };
  return (
    <Modal
      visible={visible && Boolean(revoke.selected)}
      animationType="slide"
      onRequestClose={back}>
      <ScrollView contentContainerStyle={styles.panel}>
        <Text accessibilityRole="header" style={styles.title}>
          Confirmar revocación
        </Text>
        {revoke.selected && <BanIdentity ban={revoke.selected} />}
        <Text style={styles.text}>
          Podrá volver con una invitación válida. No se reincorporará automáticamente al
          servidor.
        </Text>
        {Boolean(revoke.error) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {revoke.error}
          </Text>
        )}
        {revoke.busy && (
          <Text accessibilityLiveRegion="polite" style={styles.text}>
            Revocando baneo…
          </Text>
        )}
        <RevocationActions state={state} closePanel={closePanel} />
      </ScrollView>
    </Modal>
  );
}

function CatalogFeedback({ state }: { state: State }) {
  const bans = state.bans;
  return (
    <View>
      {bans.loading && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Cargando baneos…
        </Text>
      )}
      {bans.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {bans.error.message}
        </Text>
      )}
      {bans.stale && (
        <Text style={styles.text}>
          La lista está desactualizada. Actualizá antes de revocar.
        </Text>
      )}
      {bans.loaded && !bans.loading && bans.bans.length === 0 && (
        <Text style={styles.text}>No hay baneos activos en las páginas cargadas.</Text>
      )}
      {bans.namesError && (
        <Text accessibilityRole="alert" style={styles.error}>
          No pudimos encontrar todos los nombres. Podés identificar al usuario por su
          UUID.
        </Text>
      )}
    </View>
  );
}

function RevocationActions({
  state,
  closePanel,
}: {
  state: State;
  closePanel: () => void;
}) {
  const revoke = state.revoke;
  return (
    <View style={styles.row}>
      {!revoke.uncertain && (
        <ServerButton title="Cancelar" disabled={revoke.busy} onPress={revoke.cancel} />
      )}
      <ServerButton
        title={
          revoke.busy
            ? 'Esperando…'
            : revoke.uncertain
              ? 'Reintentar la misma acción'
              : 'Revocar baneo'
        }
        disabled={revoke.busy}
        onPress={() => void revoke.submit()}
      />
      {revoke.uncertain && (
        <ServerButton
          title="Cerrar y resolver después"
          disabled={revoke.busy}
          onPress={closePanel}
        />
      )}
    </View>
  );
}

function CatalogPaging({ state, locked }: { state: State; locked: boolean }) {
  const bans = state.bans;
  return (
    <View>
      {bans.nextCursor && (
        <ServerButton
          title="Cargar más baneos"
          disabled={bans.loading || locked || bans.stale}
          onPress={bans.loadMore}
        />
      )}
      {bans.loaded && (
        <Text style={styles.text}>
          {bans.nextCursor
            ? 'Lista parcial; hay más baneos.'
            : 'Fin de las páginas disponibles.'}
        </Text>
      )}
    </View>
  );
}
