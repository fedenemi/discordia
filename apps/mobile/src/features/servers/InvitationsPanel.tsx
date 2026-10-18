import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { useEffect, useRef, useState } from 'react';
import { Share, Text, TextInput, View } from 'react-native';
import {
  invitationExpiryOptions,
  useAuthSession,
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
  type CreatedInvitation,
  type Invitation,
  type InvitationsAdapter,
} from '@discordia/shared';

import { mobileInvitationsAdapter } from '../../core/mobileInvitationsAdapter';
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
  const [open, setOpen] = useState(false);
  return (
    <View accessibilityLabel="Administración de invitaciones" style={styles.invites}>
      <ServerButton
        title={open ? 'Cerrar invitaciones' : 'Administrar invitaciones'}
        onPress={() => setOpen(value => !value)}
      />
      {open &&
        (session ? (
          <InvitationWorkspace
            key={`${serverId}:${session.identity.userId}:${session.identity.sessionId}`}
            serverId={serverId}
            adapter={adapter}
          />
        ) : (
          <Text accessibilityRole="alert" style={styles.error}>
            La sesión terminó. Volvé a iniciar sesión.
          </Text>
        ))}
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
  useEffect(() => {
    createdId.current = form.created?.invitation.id;
    forgetCreated.current = form.forgetLink;
  }, [form.created, form.forgetLink]);
  const denied =
    list.error?.code === 'unavailable' || list.error?.code === 'session_expired';
  return (
    <View style={styles.invitationWorkspace}>
      <View style={styles.formHeading}>
        <Text accessibilityRole="header" style={styles.subtitle}>
          Invitaciones del servidor
        </Text>
        <Text style={styles.text}>
          Compartí un enlace que seguirá vigente hasta vencer, agotar sus usos o ser
          revocado.
        </Text>
      </View>
      {!denied && <InvitationCreation form={form} revoke={revoke} />}
      <InvitationList
        list={list}
        revoke={revoke}
        createdId={form.created?.invitation.id}
      />
      <Text style={styles.hint}>
        Podés administrar tus invitaciones; los dueños y administradores también pueden
        administrar las de otros miembros.
      </Text>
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
  if (form.created) {
    return <CreatedLink result={form.created} forget={form.forgetLink} revoke={revoke} />;
  }
  const blocked = form.error?.code === 'creation_uncertain' && !form.acknowledged;
  return (
    <View style={styles.invitationSection}>
      <Text accessibilityRole="header" style={styles.invitationHeading}>
        Crear una invitación
      </Text>
      <ExpiryField form={form} />
      <UsesField form={form} />
      {form.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error.message}
        </Text>
      )}
      {form.error?.code === 'creation_uncertain' && <UncertainCreation form={form} />}
      <ServerButton
        title={form.busy ? 'Creando invitación…' : 'Crear invitación'}
        primary
        disabled={form.busy || blocked}
        onPress={() => void form.submit()}
      />
    </View>
  );
}

function ExpiryField({ form }: { form: CreateState }) {
  return (
    <View style={styles.invitationField}>
      <Text style={styles.fieldLabel}>La invitación vence después de</Text>
      <View style={styles.expiryOptions}>
        {invitationExpiryOptions.map(option => {
          const selected = form.expiry === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="button"
              accessibilityState={{ selected, disabled: form.busy }}
              disabled={form.busy}
              onPress={() => form.setExpiry(option.value)}
              style={({ pressed }) => [
                styles.expiryOption,
                selected && styles.expiryOptionSelected,
                form.busy && styles.disabled,
                pressed && styles.pressed,
              ]}>
              <Text style={styles.expiryOptionText}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {form.expiryError && (
        <Text accessibilityRole="alert" style={styles.error}>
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
      <Text style={styles.hint}>De 1 a 2147483647. Vacío: usos ilimitados.</Text>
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
  const rows = list.invitations.filter(row => row.id !== createdId);
  return (
    <View style={styles.invitationSection}>
      <Text accessibilityRole="header" style={styles.invitationHeading}>
        Invitaciones activas
      </Text>
      <Text style={styles.hint}>
        Esta lista muestra la última consulta. Los enlaces completos no vuelven a
        mostrarse.
      </Text>
      <InvitationListFeedback list={list} visibleRows={rows.length} />
      {revoke.confirmation ? (
        <Text accessibilityRole="alert" style={styles.success}>
          {revoke.confirmation}
        </Text>
      ) : null}
      {rows.map(invitation => (
        <View key={invitation.id} style={styles.invitationCard}>
          <Text style={styles.fieldLabel}>Invitación {invitation.id.slice(0, 8)}</Text>
          <InvitationMetadata invitation={invitation} />
          <RevokeAction invitation={invitation} revoke={revoke} />
        </View>
      ))}
      <View style={styles.formActions}>
        <ServerButton
          title="Actualizar lista"
          disabled={list.loading || revoke.busy}
          onPress={list.refresh}
        />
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
      <ServerButton
        title={`Revocar invitación ${invitation.id.slice(0, 8)}`}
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
      <Text style={styles.text}>
        Este enlace dejará de permitir nuevos ingresos. Quienes ya se unieron permanecerán
        en el servidor.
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
