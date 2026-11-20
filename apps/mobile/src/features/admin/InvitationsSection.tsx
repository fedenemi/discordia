import {
  invitationExpiryOptions,
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
  type CreatedInvitation,
  type Invitation,
} from '@discordia/shared';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { Button, Field, LinkText, ToggleRow } from '../../design/primitives';
import { monoFamily, Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { invitationsAdapter } from '../../platform/services';
import { Choice, Heading, Hint, Notice, Row, type AdminSectionProps } from './adminKit';
import { shortDateTime } from './adminModel';

/**
 * The invitation link is returned once and never again, so it stays on screen
 * until the user says they have it; copying and sharing do not dismiss it.
 */
function CreatedLink({
  created,
  onDone,
}: {
  created: CreatedInvitation;
  onDone: () => void;
}) {
  const { colors, radius, spacing } = useTheme();
  const [copied, setCopied] = useState(false);
  return (
    <View
      style={{
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: radius.md,
        backgroundColor: colors.surface1,
      }}>
      <Hint text="Guardá este enlace ahora: no se vuelve a mostrar." />
      <Text selectable style={{ color: colors.textStrong, fontFamily: monoFamily }}>
        {created.inviteUrl}
      </Text>
      <Button
        label={copied ? 'Copiado' : 'Copiar enlace'}
        onPress={() =>
          void Clipboard.setStringAsync(created.inviteUrl).then(() => setCopied(true))
        }
      />
      <Button
        variant="ghost"
        label="Compartir"
        onPress={() => void Share.share({ message: created.inviteUrl })}
      />
      <LinkText label="Ya lo guardé" onPress={onDone} />
    </View>
  );
}

function CreateForm({
  serverId,
  onCreated,
}: {
  serverId: string;
  onCreated: () => void;
}) {
  const form = useCreateInvitation(serverId, invitationsAdapter, onCreated);
  if (form.created) {
    return <CreatedLink created={form.created} onDone={form.forgetLink} />;
  }
  // An uncertain creation may already exist; the user must accept a possible duplicate.
  const uncertain = form.error?.code === 'creation_uncertain';
  return (
    <>
      <Heading text="Vence en" />
      <Choice
        label="Vencimiento"
        value={form.expiry}
        options={invitationExpiryOptions}
        onChange={form.setExpiry}
      />
      <Field
        label="Usos máximos (opcional)"
        value={form.maxUses}
        onChangeText={form.setMaxUses}
        keyboardType="number-pad"
        error={form.usesError}
      />
      <Notice text={form.expiryError ?? form.error?.message} />
      {uncertain ? (
        <ToggleRow
          label="Crear otra de todos modos"
          detail="La anterior puede haberse creado."
          value={form.acknowledged}
          onChange={form.setAcknowledged}
        />
      ) : null}
      <Button
        label="Crear invitación"
        busy={form.busy}
        onPress={() => void form.submit()}
      />
    </>
  );
}

function describe(invitation: Invitation): string {
  const uses =
    invitation.maxUses === null
      ? `${invitation.useCount} usos`
      : `${invitation.useCount} de ${invitation.maxUses} usos`;
  const expiry = invitation.revokedAt
    ? 'Revocada'
    : invitation.expiresAt
      ? `Vence ${shortDateTime(invitation.expiresAt)}`
      : 'No vence';
  return `${uses} · ${expiry}`;
}

/**
 * Create, list and revoke invitations. Revoking asks for confirmation on the
 * row itself, because it cannot be undone and stops new members at once.
 */
export function InvitationsSection({ detail }: AdminSectionProps) {
  const list = useInvitationList(detail.id, invitationsAdapter);
  const revoke = useRevokeInvitation(detail.id, invitationsAdapter, list.remove);
  return (
    <>
      <CreateForm serverId={detail.id} onCreated={() => void list.refresh()} />
      <Heading text="Invitaciones" />
      <Notice text={list.error?.message} onRetry={() => void list.refresh()} />
      <Notice text={revoke.error?.message} />
      {revoke.confirmation ? <Hint text={revoke.confirmation} /> : null}
      {list.loaded && list.invitations.length === 0 ? (
        <Hint text="No hay invitaciones." />
      ) : null}
      {list.invitations.map((invitation, index) => (
        <Row
          key={invitation.id}
          index={index}
          title={`Creada ${shortDateTime(invitation.createdAt)}`}
          detail={describe(invitation)}>
          {invitation.revokedAt ? null : revoke.pendingId === invitation.id ? (
            <>
              <LinkText label="Confirmar" onPress={() => void revoke.confirm()} />
              <LinkText label="No" onPress={() => revoke.select(undefined)} />
            </>
          ) : (
            <LinkText label="Revocar" onPress={() => revoke.select(invitation.id)} />
          )}
        </Row>
      ))}
      {list.nextCursor ? (
        <Button
          variant="ghost"
          label="Ver más"
          busy={list.loading}
          onPress={list.loadMore}
        />
      ) : null}
    </>
  );
}
