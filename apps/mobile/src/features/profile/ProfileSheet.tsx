import {
  getPresencePresentation,
  isMutualServersEmpty,
  useAuthSession,
  usePresence,
  usePublicProfile,
  useUserBlock,
  type PublicProfileData,
  type PublicProfileModel,
} from '@discordia/shared';
import { useEffect } from 'react';
import { View } from 'react-native';

import { Avatar, Button, LinkText, Skeleton } from '../../design/primitives';
import { Sheet } from '../../design/Sheet';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { publicProfileAdapter } from '../../platform/services';
import { useWorkspaceNavigation } from '../../shell/navigation';

function Heading({
  profile,
  customStatus,
}: {
  profile: PublicProfileData;
  customStatus?: string;
}) {
  const { colors, spacing, fontSize } = useTheme();
  const presence = usePresence([profile.userId]);
  const status = presence.statuses.get(profile.userId.toLowerCase());
  const shown = getPresencePresentation(status);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Avatar
        name={profile.displayName}
        uri={profile.avatarUrl}
        size={64}
        presence={shown.status}
      />
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={2}
          style={{
            color: colors.textStrong,
            fontSize: fontSize('heading'),
            fontWeight: '800',
          }}>
          {profile.displayName}
        </Text>
        <Text style={{ color: colors.textMuted }}>{shown.label}</Text>
        {customStatus ? <Text style={{ color: colors.text }}>{customStatus}</Text> : null}
      </View>
    </View>
  );
}

/** Servers both people belong to, with paging and its own retry. */
function MutualServers({ model }: { model: PublicProfileModel }) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={{ gap: spacing.sm }}>
      <Text
        style={{
          color: colors.textMuted,
          fontSize: fontSize('caption'),
          fontWeight: '700',
          textTransform: 'uppercase',
        }}>
        Servidores en común
      </Text>
      {model.servers.map(server => (
        <View
          key={server.id}
          style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Avatar name={server.name} uri={server.iconUrl} size={28} />
          <Text numberOfLines={1} style={{ flex: 1, color: colors.text }}>
            {server.name}
          </Text>
        </View>
      ))}
      {isMutualServersEmpty(model) ? (
        <Text style={{ color: colors.textFaint }}>No comparten servidores.</Text>
      ) : null}
      {model.serversLoading ? <Skeleton width="60%" /> : null}
      {model.serversError ? (
        <LinkText label="No pudimos cargarlos. Reintentar" onPress={model.retryServers} />
      ) : null}
      {model.hasMore && !model.serversLoading ? (
        <LinkText label="Ver más" onPress={model.loadMore} />
      ) : null}
    </View>
  );
}

type ActionsProps = { profile: PublicProfileData; onClose: () => void };

/**
 * Message and block actions. The block state is read when the sheet opens; an
 * uncertain change (no confirmation from the server) disables the toggle until
 * a fresh read says what the state really is.
 */
function Actions({ profile, onClose }: ActionsProps) {
  const { colors, spacing } = useTheme();
  const navigation = useWorkspaceNavigation();
  const block = useUserBlock(profile.userId);
  const { inspect } = block;
  useEffect(() => {
    void inspect();
  }, [inspect]);
  const busy = block.phase === 'loading' || block.phase === 'pending';
  const blocked = block.blocked === true;
  return (
    <View style={{ gap: spacing.sm }}>
      <Button
        label="Enviar mensaje"
        disabled={blocked}
        onPress={() => {
          navigation.openDirect({
            userId: profile.userId,
            name: profile.displayName,
            avatarUrl: profile.avatarUrl,
          });
          onClose();
        }}
      />
      {block.phase === 'uncertain' || block.phase === 'error' ? (
        <Button
          variant="ghost"
          label="Comprobar bloqueo"
          onPress={() => void inspect()}
        />
      ) : (
        <Button
          variant={blocked ? 'ghost' : 'danger'}
          label={blocked ? 'Desbloquear' : 'Bloquear'}
          busy={busy}
          disabled={block.blocked === null}
          onPress={() => void (blocked ? block.unblock() : block.block())}
        />
      )}
      {block.error ? <Text style={{ color: colors.danger }}>{block.error}</Text> : null}
    </View>
  );
}

function Body({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { colors, spacing } = useTheme();
  const { session } = useAuthSession();
  const model = usePublicProfile(publicProfileAdapter, userId);
  if (model.status === 'loading' || model.status === 'closed') {
    return (
      <View style={{ gap: spacing.md }}>
        <Skeleton width={64} height={64} />
        <Skeleton width="70%" />
      </View>
    );
  }
  if (!model.profile) {
    return (
      <View style={{ gap: spacing.md }}>
        <Text style={{ color: colors.textMuted }}>
          {model.status === 'unavailable'
            ? 'Este perfil no está disponible.'
            : 'No pudimos cargar el perfil.'}
        </Text>
        <Button variant="ghost" label="Reintentar" onPress={model.refresh} />
      </View>
    );
  }
  const own = session?.identity.userId === userId;
  return (
    <View style={{ gap: spacing.lg }}>
      <Heading profile={model.profile} customStatus={model.customStatus} />
      {model.profile.description ? (
        <Text style={{ color: colors.text }}>{model.profile.description}</Text>
      ) : null}
      {own ? null : <MutualServers model={model} />}
      {own ? null : <Actions profile={model.profile} onClose={onClose} />}
    </View>
  );
}

/**
 * Another member's public profile, opened from a message author, a direct
 * conversation header or a notification. Nothing here is cached across sheets:
 * the body mounts when the sheet opens and reads the profile again.
 */
export function ProfileSheet({
  userId,
  onClose,
}: {
  userId?: string;
  onClose: () => void;
}) {
  return (
    <Sheet open={Boolean(userId)} title="Perfil" onClose={onClose}>
      {userId ? <Body userId={userId} onClose={onClose} /> : null}
    </Sheet>
  );
}
