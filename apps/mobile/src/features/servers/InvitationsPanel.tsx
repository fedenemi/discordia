import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import {
  useActionToastResult,
  invitationExpiryOptions,
  useAuthSession,
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
  type CreatedInvitation,
  type Invitation,
  type InvitationsAdapter,
} from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { useEffect, useRef, useState } from 'react';
import { Share, Text, View } from 'react-native';

import { mobileInvitationsAdapter } from '../../core/mobileInvitationsAdapter';
import { admin, AdminIconButton, AdminSearchSelect } from './AdministrationUI';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

type Props = Readonly<{
  serverId: string;
  adapter?: InvitationsAdapter;
}>;
type CreateState = ReturnType<typeof useCreateInvitation>;
type RevokeState = ReturnType<typeof useRevokeInvitation>;

/** Remount secret-bearing state for each login, while access-token refresh keeps
 * the same session ID and therefore preserves an invitation still on screen.
 */
export function InvitationsPanel({
  serverId,
  adapter = mobileInvitationsAdapter,
}: Props) {
  const { session } = useAuthSession();
  return (
    <View accessibilityLabel="Administración de invitaciones" style={admin.workspace}>
      {session ? (
        <InvitationWorkspace
          key={`${serverId}:${session.identity.userId}:${session.identity.sessionId}`}
          serverId={serverId}
          adapter={adapter}
        />
      ) : (
        <Text accessibilityRole="alert" style={styles.error}>
          La sesión terminó. Volvé a iniciar sesión.
        </Text>
      )}
    </View>
  );
}

function InvitationWorkspace({ serverId, adapter }: Required<Props>) {
  const list = useInvitationList(serverId, adapter);
  const createdId = useRef<string | undefined>(undefined);
  const forgetCreated = useRef<() => void>(() => undefined);
  const revoke = useRevokeInvitation(serverId, adapter, id => {
    list.remove(id);
    if (createdId.current === id) forgetCreated.current();
    list.refresh();
  });
  const form = useCreateInvitation(serverId, adapter, () => {
    list.refresh();
    revoke.select();
  });
  useActionToastResult(form.created, 'Invitación creada correctamente.');
  useEffect(() => {
    createdId.current = form.created?.invitation.id;
    forgetCreated.current = form.forgetLink;
  }, [form.created, form.forgetLink]);
  const denied =
    list.error?.code === 'unavailable' || list.error?.code === 'session_expired';
  return (
    <View style={admin.workspace}>
      {!denied && <InvitationCreation form={form} revoke={revoke} />}
      <InvitationList
        list={list}
        revoke={revoke}
        createdId={form.created?.invitation.id}
      />
    </View>
  );
}

function InvitationCreation({
  form,
  revoke,
}: {
  form: CreateState;
  revoke: RevokeState;
}) {
  const [editing, setEditing] = useState(false);
  if (form.created)
    return (
      <View style={admin.card}>
        <CreatedLink
          result={form.created}
          forget={() => {
            form.forgetLink();
            setEditing(false);
          }}
          revoke={revoke}
        />
      </View>
    );
  if (!editing && form.error?.code !== 'creation_uncertain')
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Crear invitación"
        disabled={revoke.busy || Boolean(revoke.pendingId)}
        onPress={() => setEditing(true)}
        style={admin.dashed}>
        <Text style={admin.plus}>+</Text>
      </Pressable>
    );
  const blocked = form.error?.code === 'creation_uncertain' && !form.acknowledged;
  return (
    <View style={admin.card}>
      <Text accessibilityRole="header" style={styles.invitationHeading}>
        Nueva invitación
      </Text>
      <ExpiryField form={form} />
      <UsesField form={form} />
      {form.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error.message}
        </Text>
      )}
      {form.error?.code === 'creation_uncertain' && <UncertainCreation form={form} />}
      <View style={admin.wrap}>
        <ServerButton
          title="Cancelar"
          disabled={form.busy || form.error?.code === 'creation_uncertain'}
          onPress={() => setEditing(false)}
        />
        <ServerButton
          title={form.busy ? 'Creando invitación…' : 'Crear invitación'}
          primary
          disabled={form.busy || blocked || revoke.busy || Boolean(revoke.pendingId)}
          onPress={() => void form.submit()}
        />
      </View>
    </View>
  );
}

function ExpiryField({ form }: { form: CreateState }) {
  return (
    <View style={admin.workspace}>
      <Text style={admin.muted}>Vencimiento</Text>
      <AdminSearchSelect
        label="Vencimiento de la invitación"
        valueLabel={
          invitationExpiryOptions.find(option => option.value === form.expiry)?.label
        }
        disabled={form.busy}
        options={invitationExpiryOptions.map(option => ({
          id: option.value,
          label: option.label,
        }))}
        onSelect={value => {
          const option = invitationExpiryOptions.find(item => item.value === value);
          if (option) form.setExpiry(option.value);
        }}
      />
      {form.expiryError && (
        <Text accessibilityRole="alert" style={admin.error}>
          {form.expiryError}
        </Text>
      )}
    </View>
  );
}

function UsesField({ form }: { form: CreateState }) {
  return (
    <View style={styles.invitationField}>
      <Text nativeID="invitation-uses-label" style={styles.fieldLabel}>
        Límite de usos (opcional)
      </Text>
      <TextInput
        accessibilityLabel="Límite de usos"
        accessibilityLabelledBy="invitation-uses-label"
        accessibilityHint="Entre 1 y 2147483647; vacío significa usos ilimitados"
        value={form.maxUses}
        onChangeText={form.setMaxUses}
        editable={!form.busy}
        keyboardType="number-pad"
        placeholder="Usos ilimitados"
        placeholderTextColor="#A6A6B8"
        style={[styles.input, Boolean(form.usesError) && styles.invalid]}
      />
      {form.usesError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.usesError}
        </Text>
      )}
    </View>
  );
}

function UncertainCreation({ form }: { form: CreateState }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: form.acknowledged, disabled: form.busy }}
      disabled={form.busy}
      onPress={() => form.setAcknowledged(!form.acknowledged)}
      style={({ pressed }) => [
        styles.acknowledgement,
        form.acknowledged && styles.acknowledgementSelected,
        pressed && styles.pressed,
      ]}>
      <Text style={styles.checkmark}>{form.acknowledged ? '✓' : '○'}</Text>
      <Text style={styles.text}>
        Entiendo que un nuevo intento puede crear otra invitación.
      </Text>
    </Pressable>
  );
}

/** Open the platform share sheet only after an explicit action. Discordia does
 * not copy or persist the bearer, and a successful dialog does not prove delivery.
 */
function useInvitationShare(inviteUrl: string) {
  const [feedback, setFeedback] = useState('');
  async function share() {
    try {
      const outcome = await Share.share(
        { message: inviteUrl, title: 'Invitación a Discordia' },
        { dialogTitle: 'Compartir invitación' },
      );
      setFeedback(
        outcome.action === Share.dismissedAction
          ? 'No se compartió el enlace. Sigue disponible en esta pantalla.'
          : 'Se abrieron las opciones para compartir el enlace.',
      );
    } catch {
      setFeedback(
        'No pudimos abrir las opciones. Mantené presionado el enlace para copiarlo.',
      );
    }
  }
  return { feedback, share };
}

function CreatedLink({
  result,
  forget,
  revoke,
}: {
  result: CreatedInvitation;
  forget: () => void;
  revoke: RevokeState;
}) {
  const { feedback, share } = useInvitationShare(result.inviteUrl);
  return (
    <View style={styles.invitationSection}>
      <Text accessibilityRole="alert" style={styles.success}>
        Invitación creada.
      </Text>
      <Text selectable style={styles.invitationLink}>
        {result.inviteUrl}
      </Text>
      <Text style={styles.hint}>
        Guardá este enlace ahora. Solo se muestra al crearlo; al cerrar esta sección o
        salir de la pantalla no podremos recuperarlo.
      </Text>
      <InvitationMetadata invitation={result.invitation} />
      <View style={styles.formActions}>
        <ServerButton title="Compartir enlace" onPress={() => void share()} />
        <ServerButton
          title="Ya guardé el enlace; crear otra"
          disabled={revoke.busy}
          onPress={forget}
        />
      </View>
      {feedback ? <Text style={styles.hint}>{feedback}</Text> : null}
      <RevokeAction invitation={result.invitation} revoke={revoke} />
    </View>
  );
}

function InvitationList({
  list,
  revoke,
  createdId,
}: {
  list: ReturnType<typeof useInvitationList>;
  revoke: RevokeState;
  createdId?: string;
}) {
  const [query, setQuery] = useState('');
  const rows = list.invitations.filter(
    row =>
      row.id !== createdId &&
      (row.id === revoke.pendingId ||
        row.id.toLocaleLowerCase('es').includes(query.toLocaleLowerCase('es'))),
  );
  return (
    <View style={admin.workspace}>
      <TextInput
        accessibilityLabel="Buscar invitación"
        placeholder="Buscar invitación"
        value={query}
        onChangeText={setQuery}
        editable={!revoke.busy && !revoke.pendingId}
        placeholderTextColor="#A6A6B8"
        style={admin.input}
      />
      <InvitationListFeedback list={list} visibleRows={rows.length} />
      {revoke.confirmation ? (
        <ActionToast message={revoke.confirmation} tone="success" />
      ) : null}
      {rows.map(invitation => (
        <InvitationRow key={invitation.id} invitation={invitation} revoke={revoke} />
      ))}
      <View style={styles.formActions}>
        {Boolean(list.error || revoke.error) && (
          <ServerButton
            title="Reintentar lista"
            disabled={list.loading || revoke.busy}
            onPress={list.refresh}
          />
        )}
        {list.nextCursor ? (
          <ServerButton
            title="Cargar más invitaciones"
            disabled={list.loading || revoke.busy}
            onPress={list.loadMore}
          />
        ) : null}
      </View>
    </View>
  );
}

function InvitationRow({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: RevokeState;
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = revoke.pendingId === invitation.id;
  return (
    <View style={admin.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Invitación ${invitation.id.slice(0, 8)}`}
        accessibilityState={{
          expanded: expanded || pending,
          disabled: revoke.busy || Boolean(revoke.pendingId),
        }}
        disabled={revoke.busy || Boolean(revoke.pendingId)}
        onPress={() => setExpanded(value => !value)}
        style={[admin.row, { minHeight: 48 }]}>
        <View style={admin.grow}>
          <Text style={admin.body}>Invitación {invitation.id.slice(0, 8)}</Text>
          <Text style={admin.muted}>
            {invitation.useCount} / {invitation.maxUses ?? '∞'} usos
          </Text>
        </View>
        <Text style={admin.muted}>{expanded || pending ? '⌃' : '⌄'}</Text>
      </Pressable>
      {(expanded || pending) && (
        <View style={admin.divider}>
          <InvitationMetadata invitation={invitation} />
          <RevokeAction invitation={invitation} revoke={revoke} />
        </View>
      )}
    </View>
  );
}

function InvitationListFeedback({
  list,
  visibleRows,
}: {
  list: ReturnType<typeof useInvitationList>;
  visibleRows: number;
}) {
  return (
    <>
      {list.loading ? <Text style={styles.text}>Cargando invitaciones…</Text> : null}
      {list.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {list.error.message}
        </Text>
      ) : null}
      {list.loaded && !list.loading && !list.error && visibleRows === 0 ? (
        <Text style={styles.text}>
          No hay otras invitaciones activas para administrar.
        </Text>
      ) : null}
    </>
  );
}

function InvitationMetadata({ invitation }: { invitation: Invitation }) {
  const date = (value: string) =>
    new Date(value).toLocaleString('es-AR', { hourCycle: 'h23' });
  return (
    <View style={styles.invitationMetadata}>
      <Text style={styles.hint}>Creada: {date(invitation.createdAt)}</Text>
      <Text style={styles.hint}>
        Vencimiento:{' '}
        {invitation.expiresAt ? date(invitation.expiresAt) : 'Sin vencimiento'}
      </Text>
      <Text style={styles.hint}>
        Usos: {invitation.useCount} / {invitation.maxUses ?? 'Sin límite'}
      </Text>
    </View>
  );
}

function RevokeAction({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: RevokeState;
}) {
  const pending = revoke.pendingId === invitation.id;
  if (!pending) {
    return (
      <AdminIconButton
        icon="delete"
        label={`Revocar invitación ${invitation.id.slice(0, 8)}`}
        disabled={revoke.busy}
        onPress={() => revoke.select(invitation.id)}
      />
    );
  }
  return <RevokeConfirmation invitation={invitation} revoke={revoke} />;
}

function RevokeConfirmation({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: RevokeState;
}) {
  return (
    <View
      accessibilityLabel={`Revocar invitación ${invitation.id.slice(0, 8)}`}
      style={styles.revokeConfirmation}>
      <Text style={admin.muted}>
        El enlace dejará de permitir nuevos ingresos. Los miembros actuales permanecerán.
      </Text>
      {revoke.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {revoke.error.message}
        </Text>
      ) : null}
      <ServerButton
        title="Cancelar revocación"
        disabled={revoke.busy}
        onPress={() => revoke.select()}
      />
      <ServerButton
        title={revoke.busy ? 'Revocando…' : 'Confirmar revocación'}
        primary
        disabled={revoke.busy}
        onPress={() => void revoke.confirm()}
      />
    </View>
  );
}
