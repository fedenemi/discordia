import {
  InvitationJoinError,
  useCreateServer,
  useServerDeparture,
  validateServerIcon,
  type InvitationRedemption,
  type MembershipAdapter,
  type ServerIconUpload,
  type ServersAdapter,
  type ServerSummary,
} from '@discordia/shared';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { Avatar, Button, Field, LinkText } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { FormError } from '../auth/LoginView';
import { parseInvitationInput } from './navigationModel';

/** Let the user pick one image and describe it the way the upload needs. */
async function pickIcon(): Promise<ServerIconUpload | undefined> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 0.9,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return undefined;
  return {
    kind: 'native',
    uri: asset.uri,
    fileName: asset.fileName ?? 'icono.jpg',
    mimeType: asset.mimeType ?? 'image/jpeg',
    size: asset.fileSize ?? 0,
  };
}

type IconPickerProps = {
  name: string;
  icon?: ServerIconUpload;
  onChoose: () => void;
  onClear: () => void;
};

/** Preview of the icon (or the initials fallback) with its two actions. */
function IconPicker({ name, icon, onChoose, onClear }: IconPickerProps) {
  const { colors, spacing } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Avatar
        name={name || '?'}
        uri={icon?.kind === 'native' ? icon.uri : null}
        size={56}
      />
      <View style={{ gap: spacing.xs }}>
        <LinkText label={icon ? 'Cambiar ícono' : 'Elegir ícono'} onPress={onChoose} />
        {icon ? (
          <LinkText label="Quitar ícono" onPress={onClear} />
        ) : (
          <Text style={{ color: colors.textFaint }}>Opcional · JPEG, PNG o WebP</Text>
        )}
      </View>
    </View>
  );
}

type CreateServerFormProps = {
  adapter: ServersAdapter;
  onCreated: (server: ServerSummary) => void;
};

/**
 * Name and optional icon for a new server. The shared hook keeps one request id
 * per logical attempt, so retrying after an uncertain network result cannot
 * create the server twice.
 */
export function CreateServerForm({ adapter, onCreated }: CreateServerFormProps) {
  const form = useCreateServer(onCreated, adapter);

  async function chooseIcon() {
    try {
      const icon = await pickIcon();
      if (!icon) return;
      const problem = validateServerIcon(icon);
      if (problem) form.rejectIconSelection(problem);
      else form.setIcon(icon);
    } catch {
      form.rejectIconSelection('No pudimos abrir tus fotos.');
    }
  }

  return (
    <>
      <IconPicker
        name={form.name}
        icon={form.icon}
        onChoose={() => void chooseIcon()}
        onClear={() => form.setIcon(undefined)}
      />
      <FormError message={form.iconError} />
      <Field
        label="Nombre del servidor"
        value={form.name}
        onChangeText={form.setName}
        error={form.nameError}
        maxLength={100}
        onSubmitEditing={() => void form.submit()}
      />
      <Button
        label="Crear servidor"
        busy={form.busy}
        onPress={() => void form.submit()}
      />
      <FormError message={form.error} />
    </>
  );
}

type JoinServerFormProps = {
  redeem: InvitationRedemption;
  /** Token from an opened invitation link; redeemed without typing. */
  initialToken?: string;
  onJoined: (serverId: string, joined: boolean) => void;
};

/**
 * Join with an invitation: paste the link (or its token), or arrive here from
 * an opened link. A failed attempt is never resent automatically because the
 * server may already have admitted the member.
 */
export function JoinServerForm({ redeem, initialToken, onJoined }: JoinServerFormProps) {
  const [text, setText] = useState(initialToken ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => attempt.current?.abort(), []);

  async function submit() {
    if (busy) return;
    const token = parseInvitationInput(text);
    if (!token) {
      setError('Pegá el enlace de invitación completo.');
      return;
    }
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await redeem(token, controller.signal);
      if (!controller.signal.aborted) onJoined(result.serverId, result.joined);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(
        failure instanceof InvitationJoinError
          ? failure.message
          : 'No pudimos usar la invitación. Intentá nuevamente.',
      );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <Field
        label="Enlace de invitación"
        value={text}
        onChangeText={setText}
        autoCapitalize="none"
        autoCorrect={false}
        onSubmitEditing={() => void submit()}
      />
      <Button label="Unirme" busy={busy} onPress={() => void submit()} />
      <FormError message={error} />
    </>
  );
}

type LeaveServerProps = {
  serverId: string;
  serverName: string;
  adapter: MembershipAdapter;
  onLeft: () => void;
};

/**
 * Confirm leaving a server. The sheet first reads the current membership: an
 * owner cannot leave, and after an uncertain write only a re-check is offered,
 * never a second removal that could undo a rejoin from another device.
 */
export function LeaveServer({ serverId, serverName, adapter, onLeft }: LeaveServerProps) {
  const { colors } = useTheme();
  const departure = useServerDeparture(serverId, adapter, onLeft);
  const check = useRef(departure.open);
  useEffect(() => {
    void check.current();
  }, []);

  const membership = departure.membership;
  if (!membership && departure.busy) return <ActivityIndicator color={colors.accent} />;
  const canConfirm = membership && !membership.isOwner && !departure.uncertain;
  return (
    <>
      {canConfirm ? (
        <Text style={{ color: colors.text }}>
          Vas a salir de {serverName}. Para volver vas a necesitar una invitación.
        </Text>
      ) : null}
      <FormError message={departure.error} />
      {canConfirm ? (
        <Button
          variant="danger"
          label="Salir del servidor"
          busy={departure.busy}
          onPress={() => void departure.confirm()}
        />
      ) : membership?.isOwner ? null : (
        <Button
          variant="ghost"
          label="Comprobar de nuevo"
          busy={departure.busy}
          onPress={() => void departure.check()}
        />
      )}
    </>
  );
}
