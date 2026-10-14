import { useState } from 'react';
import {
  getActiveSession,
  useServerModeration,
  type ModerationAdapter,
} from '@discordia/shared';
import { Modal, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { getMobileModerationAdapter } from '../../core/mobileModerationAdapter';
import { ServerButton } from './ServerControls';
import { BanCatalog, RevokeBanModal, useBanCatalogFocus } from './BanCatalog';

type Props = {
  serverId: string;
  enabled: boolean;
  refreshNavigation: () => void;
  adapter?: ModerationAdapter;
};
type State = ReturnType<typeof useServerModeration>;

export function ModerationPanel(props: Props) {
  const [opened, setOpened] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <View>
      {props.enabled && (
        <ServerButton
          title="Moderación"
          onPress={() => {
            setOpened(true);
            setOpen(true);
          }}
        />
      )}
      {opened && (
        <ModerationWorkspace {...props} open={open} close={() => setOpen(false)} />
      )}
    </View>
  );
}

/** Preserve the shared owner when either modal closes; an uncertain dispatched
 * command remains frozen until reconciliation, exact retry, or login retirement.
 */
function ModerationWorkspace({
  open,
  close,
  adapter = getMobileModerationAdapter(),
  ...props
}: Props & { open: boolean; close: () => void }) {
  const [section, setSection] = useState<'members' | 'bans'>('members');
  const state = useServerModeration(
    props.serverId,
    adapter,
    props.enabled,
    props.refreshNavigation,
    open && section === 'bans',
  );
  const catalogVisible = open && section === 'bans' && state.available;
  useBanCatalogFocus(catalogVisible && !state.revoke.selected, state.bans.refresh);
  const visible = open && props.enabled;
  return (
    <>
      <Modal
        visible={
          visible &&
          !state.ban.selected &&
          !state.revoke.selected &&
          !state.mute.selected
        }
        animationType="slide"
        onRequestClose={close}>
        <RosterPanel
          state={state}
          close={close}
          section={section}
          setSection={setSection}
        />
      </Modal>
      <RevokeBanModal
        state={state}
        visible={visible && state.available}
        closePanel={close}
      />
      <MuteModal
        state={state}
        visible={visible && state.available}
        close={close}
      />
      <Modal
        visible={visible && state.available && Boolean(state.ban.selected)}
        animationType="slide"
        onRequestClose={() => {
          if (!state.ban.busy) {
            if (state.ban.uncertain) close();
            else state.ban.cancel();
          }
        }}>
        <BanConfirmation state={state} close={close} />
      </Modal>
    </>
  );
}

function RosterPanel({
  state,
  close,
  section,
  setSection,
}: {
  state: State;
  close: () => void;
  section: 'members' | 'bans';
  setSection: (section: 'members' | 'bans') => void;
}) {
  return (
    <ScrollView contentContainerStyle={styles.panel}>
      <Text accessibilityRole="header" style={styles.title}>
        Moderación de miembros
      </Text>
      <ServerButton
        title="Cerrar moderación"
        onPress={close}
        disabled={state.ban.busy || state.revoke.busy || state.mute.busy}
      />
      {!state.available ? (
        <Text accessibilityRole="alert" style={styles.error}>
          La moderación ya no está disponible. Actualizá el servidor.
        </Text>
      ) : (
        <View style={styles.group}>
          <ServerButton
            title="Miembros"
            disabled={Boolean(
              state.ban.selected || state.revoke.selected || state.mute.selected,
            )}
            onPress={() => setSection('members')}
          />
          <ServerButton
            title="Baneos activos"
            disabled={Boolean(
              state.ban.selected || state.revoke.selected || state.mute.selected,
            )}
            onPress={() => setSection('bans')}
          />
          {section === 'members' ? (
            <ModerationMembers state={state} />
          ) : (
            <BanCatalog state={state} />
          )}
        </View>
      )}
      {Boolean(state.ban.notice) && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {state.ban.notice}
        </Text>
      )}
      {Boolean(state.mute.notice) && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {state.mute.notice}
        </Text>
      )}
    </ScrollView>
  );
}

function ModerationMembers({ state }: { state: State }) {
  return (
    <View style={styles.group}>
      <RosterFeedback state={state} />
      <RosterControls state={state} />
      <MemberRows state={state} />
    </View>
  );
}

function RosterFeedback({ state }: { state: State }) {
  const members = state.members;
  return (
    <View style={styles.group}>
      <Text style={styles.text}>
        Elegí un miembro para aplicar o levantar un mute temporal, o banearlo. Los
        permisos y la jerarquía determinan las acciones disponibles.
      </Text>
      {members.loading && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Cargando miembros…
        </Text>
      )}
      {members.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {members.error.message}
        </Text>
      )}
      {members.stale && <Text style={styles.text}>La lista está desactualizada.</Text>}
      {members.loaded && members.members.length === 0 && (
        <Text style={styles.text}>No hay miembros en la página cargada.</Text>
      )}
      {members.namesError && (
        <Text accessibilityRole="alert" style={styles.error}>
          No pudimos consultar todos los nombres. Los miembros sin nombre no se pueden
          seleccionar.
        </Text>
      )}
    </View>
  );
}

function RosterControls({ state }: { state: State }) {
  const members = state.members;
  const locked = moderationLocked(state);
  return (
    <>
      <ServerButton
        title="Actualizar miembros"
        disabled={members.loading || locked}
        onPress={() => void members.refresh()}
      />
      {members.namesError && (
        <ServerButton
          title="Reintentar nombres"
          disabled={members.loading || locked}
          onPress={() => void members.retryNames()}
        />
      )}
      {members.nextCursor && (
        <ServerButton
          title="Cargar más miembros"
          disabled={members.loading || locked}
          onPress={members.loadMore}
        />
      )}
      {members.loaded && (
        <Text style={styles.text}>
          {members.nextCursor
            ? 'Lista parcial; hay más miembros.'
            : 'Fin de las páginas disponibles.'}
        </Text>
      )}
    </>
  );
}

function MemberRows({ state }: { state: State }) {
  const members = state.members;
  const locked = moderationLocked(state);
  return (
    <>
      {members.members.map(member => (
        <View key={member.membershipId} style={styles.member}>
          <Text style={styles.name}>
            {member.displayName ?? 'Nombre no disponible'}
          </Text>
          <Text selectable style={styles.identity}>
            {member.userId}
          </Text>
          {member.currentMute && (
            <Text style={styles.text}>
              Mute vigente hasta{' '}
              {new Date(member.currentMute.expiresAt).toLocaleString('es-AR')}
            </Text>
          )}
          {member.userId !== getActiveSession()?.identity.userId && (
            <View style={styles.group}>
              <ServerButton
                title={member.currentMute ? 'Levantar mute' : 'Aplicar mute'}
                accessibilityLabel={`${member.currentMute ? 'Levantar mute de' : 'Aplicar mute a'} ${member.displayName ?? member.userId}`}
                disabled={
                  !member.displayName ||
                  locked ||
                  members.loading ||
                  members.stale
                }
                onPress={() => state.mute.select(member)}
              />
              <ServerButton
                title="Banear"
                accessibilityLabel={`Banear a ${member.displayName ?? member.userId}`}
                destructive
                disabled={
                  !member.displayName ||
                  locked ||
                  members.loading ||
                  members.stale
                }
                onPress={() => state.ban.select(member)}
              />
            </View>
          )}
        </View>
      ))}
    </>
  );
}

function moderationLocked(state: State) {
  return (
    state.ban.busy ||
    state.ban.uncertain ||
    state.revoke.busy ||
    state.revoke.uncertain ||
    state.mute.busy ||
    state.mute.uncertain
  );
}

function MuteModal({
  state,
  visible,
  close,
}: {
  state: State;
  visible: boolean;
  close: () => void;
}) {
  const mute = state.mute;
  const applying = mute.action === 'apply';
  return (
    <Modal
      visible={visible && Boolean(mute.selected)}
      animationType="slide"
      onRequestClose={() => {
        if (!mute.busy) {
          if (mute.uncertain) close();
          else mute.cancel();
        }
      }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.panel}>
        <Text accessibilityRole="header" style={styles.title}>
          {applying ? 'Aplicar mute temporal' : 'Levantar mute temporal'}
        </Text>
        <Text style={styles.name}>Miembro: {mute.selected?.displayName}</Text>
        {applying ? (
          <TextInput
            accessibilityLabel="Duración del mute en minutos"
            accessibilityHint="Ingresá una duración mayor que cero"
            keyboardType="numeric"
            value={mute.duration}
            editable={!mute.busy && !mute.uncertain}
            onChangeText={mute.setDuration}
            style={styles.input}
          />
        ) : (
          <Text style={styles.text}>
            Vigente hasta{' '}
            {mute.selected?.currentMute
              ? new Date(mute.selected.currentMute.expiresAt).toLocaleString(
                  'es-AR',
                )
              : 'una fecha no disponible'}
            .
          </Text>
        )}
        {Boolean(mute.error) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {mute.error}
          </Text>
        )}
        {mute.busy && (
          <Text accessibilityLiveRegion="polite" style={styles.text}>
            Consultando la acción…
          </Text>
        )}
        {!mute.uncertain && (
          <ServerButton
            title="Cancelar"
            disabled={mute.busy}
            onPress={mute.cancel}
          />
        )}
        {applying && mute.uncertain && (
          <ServerButton
            title="Consultar estado"
            disabled={mute.busy}
            onPress={() => void mute.reconcile()}
          />
        )}
        <ServerButton
          title={
            mute.busy
              ? 'Esperando…'
              : mute.uncertain
                ? 'Reintentar la misma acción'
                : applying
                  ? 'Aplicar mute'
                  : 'Levantar mute'
          }
          destructive={!applying}
          disabled={mute.busy}
          onPress={() => void mute.submit()}
        />
        {mute.uncertain && (
          <ServerButton
            title="Cerrar y resolver después"
            disabled={mute.busy}
            onPress={close}
          />
        )}
      </ScrollView>
    </Modal>
  );
}

function BanConfirmation({ state, close }: { state: State; close: () => void }) {
  const ban = state.ban;
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.panel}>
      <Text accessibilityRole="header" style={styles.title}>
        Confirmar baneo
      </Text>
      <Text style={styles.name}>Vas a banear a {ban.selected?.displayName}.</Text>
      <Text selectable style={styles.identity}>
        {ban.selected?.userId}
      </Text>
      <Text style={styles.text}>
        Perderá acceso al servidor y no podrá volver con invitaciones mientras el baneo
        esté activo. La acción afecta al usuario aunque salga y vuelva a unirse.
      </Text>
      <BanReason state={state} />
      <BanActions state={state} close={close} />
    </ScrollView>
  );
}

function BanReason({ state }: { state: State }) {
  const ban = state.ban;
  return (
    <>
      <Text nativeID="ban-reason-label" style={styles.name}>
        Motivo (opcional)
      </Text>
      <TextInput
        accessibilityLabel="Motivo (opcional)"
        accessibilityLabelledBy="ban-reason-label"
        accessibilityHint="Hasta 500 caracteres"
        multiline
        value={ban.reason}
        onChangeText={ban.setReason}
        editable={!ban.busy && !ban.uncertain}
        style={styles.input}
      />
      <Text style={styles.text}>Hasta 500 caracteres.</Text>
      {Boolean(ban.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {ban.error}
        </Text>
      )}
      {ban.busy && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Consultando la acción…
        </Text>
      )}
    </>
  );
}

function BanActions({ state, close }: { state: State; close: () => void }) {
  const ban = state.ban;
  return (
    <>
      {!ban.uncertain && (
        <ServerButton title="Cancelar" disabled={ban.busy} onPress={ban.cancel} />
      )}
      {ban.uncertain && (
        <ServerButton
          title="Consultar estado"
          disabled={ban.busy}
          onPress={() => void ban.reconcile()}
        />
      )}
      <ServerButton
        title={
          ban.busy
            ? 'Esperando…'
            : ban.uncertain
              ? 'Reintentar la misma acción'
              : 'Banear miembro'
        }
        destructive
        disabled={ban.busy}
        onPress={() => void ban.submit()}
      />
      {ban.uncertain && (
        <ServerButton
          title="Cerrar y resolver después"
          disabled={ban.busy}
          onPress={close}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  panel: {
    flexGrow: 1,
    padding: 24,
    paddingTop: 48,
    gap: 16,
    backgroundColor: '#1B1B29',
  },
  group: { gap: 14 },
  title: { color: '#F5F5FA', fontSize: 24, fontWeight: '700' },
  name: { color: '#F5F5FA', fontSize: 18, fontWeight: '600' },
  text: { color: '#BABACC', fontSize: 16, lineHeight: 24 },
  identity: { color: '#BABACC', fontSize: 13 },
  error: { color: '#FFB5BE', fontSize: 16 },
  member: { gap: 8, paddingVertical: 12, borderBottomWidth: 1, borderColor: '#4A4960' },
  input: {
    color: '#F5F5FA',
    backgroundColor: '#151521',
    minHeight: 100,
    padding: 12,
    borderWidth: 1,
    borderColor: '#6E6B92',
    borderRadius: 12,
    textAlignVertical: 'top',
  },
});
