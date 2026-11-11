import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { KickMemberConfirmation } from './KickMemberConfirmation';
import { ActionToast } from '../../components/ui/ActionToast';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';
import { useState } from 'react';
import {
  getActiveSession,
  useModerationAudit,
  useServerModeration,
  useModerationReports,
  type ModerationAdapter,
} from '@discordia/shared';
import { StyleSheet, Text, View } from 'react-native';
import { getMobileModerationAdapter } from '../../core/mobileModerationAdapter';
import { ServerButton } from './ServerControls';
import { admin, MemberAvatar } from './AdministrationUI';
import { BanCatalog, useBanCatalogFocus } from './BanCatalog';
import { ModerationAudit } from './ModerationAudit';
import { ModerationReports } from './ModerationReports';

type Props = {
  serverId: string;
  enabled: boolean;
  refreshNavigation: () => void;
  adapter?: ModerationAdapter;
};
type State = ReturnType<typeof useServerModeration>;
type AuditState = ReturnType<typeof useModerationAudit>;
type ModerationSection = 'members' | 'bans' | 'audit' | 'reports';

export function ModerationPanel(props: Props) {
  return <ModerationWorkspace {...props} />;
}

/** Keep the Shared command owner mounted across section and confirmation views.
 * Inline confirmations never replace or retry an uncertain captured command.
 */
function ModerationWorkspace({
  adapter = getMobileModerationAdapter(),
  ...props
}: Props) {
  const [section, setSection] = useState<ModerationSection>('members');
  const state = useServerModeration(
    props.serverId,
    adapter,
    props.enabled,
    props.refreshNavigation,
    section === 'bans',
  );
  const audit = useModerationAudit(
    props.serverId,
    adapter,
    props.enabled && state.available,
    section === 'audit',
    props.refreshNavigation,
  );
  useBanCatalogFocus(
    section === 'bans' && state.available && !state.revoke.selected,
    state.bans.refresh,
  );
  const reports = useModerationReports(
    props.serverId,
    adapter,
    props.enabled,
    section === 'reports',
    props.refreshNavigation,
  );
  return (
    <RosterPanel
      state={state}
      audit={audit}
      section={section}
      setSection={setSection}
      reports={reports}
    />
  );
}

function RosterPanel({
  state,
  audit,
  section,
  setSection,
  reports,
}: {
  state: State;
  audit: AuditState;
  section: ModerationSection;
  setSection: (section: ModerationSection) => void;
  reports: ReturnType<typeof useModerationReports>;
}) {
  return (
    <View style={admin.workspace}>
      {!state.available ? (
        <Text accessibilityRole="alert" style={styles.error}>
          La moderación ya no está disponible. Actualizá el servidor.
        </Text>
      ) : (
        <ModerationSections
          state={state}
          audit={audit}
          section={section}
          setSection={setSection}
          reports={reports}
        />
      )}
      {state.available && state.kick.selected && (
        <KickMemberConfirmation kick={state.kick} />
      )}
      {Boolean(state.kick.notice) && (
        <ActionToast message={state.kick.notice} tone="success" />
      )}
      {Boolean(state.ban.notice) && (
        <ActionToast message={state.ban.notice} tone="success" />
      )}
      {Boolean(state.mute.notice) && (
        <ActionToast message={state.mute.notice} tone="success" />
      )}
    </View>
  );
}

function ModerationSections({
  state,
  audit,
  section,
  setSection,
  reports,
}: {
  state: State;
  audit: AuditState;
  section: ModerationSection;
  setSection: (section: ModerationSection) => void;
  reports: ReturnType<typeof useModerationReports>;
}) {
  const selected = Boolean(
    state.ban.selected ||
    state.revoke.selected ||
    state.mute.selected ||
    state.kick.selected ||
    reports.resolution.selected,
  );
  return (
    <View style={admin.workspace}>
      <View style={admin.wrap}>
        <ServerButton
          title="Miembros"
          selected={section === 'members'}
          disabled={selected}
          onPress={() => setSection('members')}
        />
        <ServerButton
          title="Baneos activos"
          selected={section === 'bans'}
          disabled={selected}
          onPress={() => setSection('bans')}
        />
        <ServerButton
          title="Registro de auditoría"
          selected={section === 'audit'}
          disabled={selected}
          onPress={() => setSection('audit')}
        />
        {reports.available && (
          <ServerButton
            title="Reportes"
            selected={section === 'reports'}
            disabled={selected}
            onPress={() => setSection('reports')}
          />
        )}
      </View>
      {section === 'members' ? (
        <ModerationMembers state={state} />
      ) : section === 'bans' ? (
        <BanCatalog state={state} />
      ) : section === 'audit' ? (
        <ModerationAudit state={audit} />
      ) : (
        <ModerationReports state={reports} />
      )}
    </View>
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
      {(members.error || members.stale) && (
        <ServerButton
          title="Reintentar miembros"
          disabled={members.loading || locked}
          onPress={() => void members.refresh()}
        />
      )}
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
    </>
  );
}

function MemberRows({ state }: { state: State }) {
  const [query, setQuery] = useState('');
  const members = state.members;
  const locked = moderationLocked(state);
  const pending = Boolean(state.ban.selected || state.mute.selected);
  const rows = members.members.filter(
    member =>
      (member.displayName ?? 'Nombre no disponible')
        .toLocaleLowerCase('es')
        .includes(query.toLocaleLowerCase('es')) ||
      member.membershipId === state.mute.selected?.membershipId ||
      member.userId === state.ban.selected?.userId,
  );
  return (
    <View style={admin.workspace}>
      <TextInput
        accessibilityLabel="Buscar miembro para moderar"
        placeholder="Buscar miembro"
        value={query}
        onChangeText={setQuery}
        editable={!pending && !locked}
        style={admin.input}
        placeholderTextColor="#A6A6B8"
      />
      {rows.map(member => (
        <ModerationMemberCard
          key={member.membershipId}
          member={member}
          state={state}
          locked={locked || pending}
        />
      ))}
      {members.loaded && !rows.length && (
        <Text style={admin.muted}>
          No hay miembros que coincidan en la lista cargada.
        </Text>
      )}
    </View>
  );
}

function ModerationMemberCard({
  member,
  state,
  locked,
}: {
  member: State['members']['members'][number];
  state: State;
  locked: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const muting = state.mute.selected?.membershipId === member.membershipId;
  const banning = state.ban.selected?.userId === member.userId;
  const kicking = state.kick.selected?.membershipId === member.membershipId;
  const open = expanded || muting || banning || kicking;
  return (
    <View style={admin.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={member.displayName ?? 'Nombre no disponible'}
        accessibilityState={{ expanded: open, disabled: locked }}
        disabled={locked}
        onPress={() => setExpanded(value => !value)}
        style={[admin.row, { minHeight: 48 }]}>
        <MemberAvatar name={member.displayName ?? '?'} />
        <Text style={[admin.body, admin.grow]}>
          {member.displayName ?? 'Nombre no disponible'}
        </Text>
        <Text style={admin.muted}>{open ? '⌃' : '⌄'}</Text>
      </Pressable>
      {member.currentMute && (
        <Text style={admin.badge}>
          Silenciado hasta{' '}
          {new Date(member.currentMute.expiresAt).toLocaleString('es-AR')}
        </Text>
      )}
      {open && (
        <View style={admin.divider}>
          {member.userId !== getActiveSession()?.identity.userId && (
            <ModerationMemberActions member={member} state={state} locked={locked} />
          )}
          {muting && <MuteConfirmation state={state} />}
          {banning && <BanConfirmation state={state} />}
        </View>
      )}
    </View>
  );
}

function ModerationMemberActions({
  member,
  state,
  locked,
}: {
  member: State['members']['members'][number];
  state: State;
  locked: boolean;
}) {
  const disabled =
    !member.displayName || locked || state.members.loading || state.members.stale;
  return (
    <View style={admin.wrap}>
      {state.kick.supported && (
        <ServerButton
          title="Expulsar"
          destructive
          accessibilityLabel={`Expulsar a ${member.displayName ?? ''}`}
          disabled={disabled}
          onPress={() => state.kick.select(member)}
        />
      )}

      <ServerButton
        title={member.currentMute ? 'Levantar mute' : 'Silenciar'}
        accessibilityLabel={`${member.currentMute ? 'Levantar mute de' : 'Silenciar a'} ${member.displayName ?? ''}`}
        disabled={disabled}
        onPress={() => state.mute.select(member)}
      />
      <ServerButton
        title="Banear"
        destructive
        accessibilityLabel={`Banear a ${member.displayName ?? ''}`}
        disabled={disabled}
        onPress={() => state.ban.select(member)}
      />
    </View>
  );
}

function moderationLocked(state: State) {
  return (
    state.ban.busy ||
    state.ban.uncertain ||
    state.revoke.busy ||
    state.revoke.uncertain ||
    state.mute.busy ||
    state.mute.uncertain ||
    Boolean(state.kick.selected) ||
    state.kick.busy ||
    state.kick.uncertain
  );
}

function MuteConfirmation({ state }: { state: State }) {
  const mute = state.mute;
  const applying = mute.action === 'apply';
  return (
    <View style={admin.divider}>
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
            ? new Date(mute.selected.currentMute.expiresAt).toLocaleString('es-AR')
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
        <ServerButton title="Cancelar" disabled={mute.busy} onPress={mute.cancel} />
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
    </View>
  );
}

function BanConfirmation({ state }: { state: State }) {
  const ban = state.ban;
  return (
    <View style={admin.divider}>
      <Text accessibilityRole="header" style={styles.title}>
        Confirmar baneo
      </Text>
      <Text style={styles.name}>Vas a banear a {ban.selected?.displayName}.</Text>
      <Text style={styles.text}>
        Perderá acceso al servidor y no podrá volver con invitaciones mientras el baneo
        esté activo. La acción afecta al usuario aunque salga y vuelva a unirse.
      </Text>
      <BanReason state={state} />
      <BanActions state={state} />
    </View>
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

function BanActions({ state }: { state: State }) {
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
    </>
  );
}

const styles = StyleSheet.create({
  panel: {
    flexGrow: 1,
    padding: 16,
    gap: 12,
    backgroundColor: theme.colors.surface,
  },
  group: { gap: 8 },
  title: { color: theme.colors.text, fontSize: 18, fontWeight: '700' },
  name: { color: theme.colors.text, fontSize: 15, fontWeight: '600' },
  text: { color: theme.colors.muted, fontSize: 14, lineHeight: 21 },
  identity: { color: theme.colors.muted, fontSize: 13 },
  error: { color: '#FFB5BE', fontSize: 16 },
  member: {
    gap: 8,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  input: {
    color: theme.colors.text,
    backgroundColor: theme.colors.surface,
    minHeight: 64,
    padding: 12,
    borderWidth: 1,
    borderColor: '#6E6B92',
    borderRadius: 12,
    textAlignVertical: 'top',
  },
});
