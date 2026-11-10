import {
  getPresencePresentation,
  isMutualServersEmpty,
  type PresenceStatus,
  type PublicProfileModel,
} from '@discordia/shared';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Avatar } from '../../components/ui/Avatar';
import { styles } from './publicProfileStyles';

type Props = {
  model: PublicProfileModel;
  onClose(): void;
  presenceStatus?: PresenceStatus | null;
};
export function PublicProfile({ model, onClose, presenceStatus }: Props) {
  return (
    <ScrollView style={styles.body} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.hint}>Perfil público</Text>
        <Action label="Cerrar perfil" onPress={onClose} />
      </View>
      {model.status === 'ready' && model.profile ? (
        <>
          <PublicIdentity model={model} presenceStatus={presenceStatus} />
          <CommonServers model={model} />
        </>
      ) : (
        <ProfileNotice model={model} />
      )}
    </ScrollView>
  );
}
function PublicIdentity({
  model,
  presenceStatus,
}: Pick<Props, 'model' | 'presenceStatus'>) {
  const profile = model.profile!,
    presence = getPresencePresentation(presenceStatus);
  return (
    <View style={styles.section}>
      <Avatar uri={profile.avatarUrl} size={80} />
      <Text accessibilityRole="header" style={styles.title}>
        {profile.displayName}
      </Text>
      <Text style={styles.hint}>{presence.label}</Text>
      <Text accessibilityRole="header" style={styles.heading}>
        Descripción
      </Text>
      <Text style={styles.text}>{profile.description || 'Sin descripción.'}</Text>
    </View>
  );
}
function CommonServers({ model }: Pick<Props, 'model'>) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        Servidores en común
      </Text>
      {model.serversLoading && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          Cargando servidores…
        </Text>
      )}
      {model.serversError && (
        <View>
          <Text accessibilityRole="alert" style={styles.text}>
            No pudimos consultar los servidores en común.
          </Text>
          <Action label="Reintentar servidores" onPress={model.retryServers} />
        </View>
      )}
      {isMutualServersEmpty(model) && (
        <Text style={styles.hint}>No comparten servidores.</Text>
      )}
      {model.servers.map(server => (
        <View key={server.id} style={styles.server}>
          <Avatar uri={server.iconUrl} />
          <Text style={[styles.text, styles.serverName]}>{server.name}</Text>
        </View>
      ))}
      {model.hasMore && (
        <Action
          label="Ver más servidores"
          disabled={model.serversLoading}
          onPress={model.loadMore}
        />
      )}
    </View>
  );
}
function ProfileNotice({ model }: Pick<Props, 'model'>) {
  if (model.status === 'unavailable')
    return (
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        Perfil no disponible.
      </Text>
    );
  if (model.status === 'error')
    return (
      <View>
        <Text accessibilityRole="alert" style={styles.text}>
          No pudimos cargar el perfil.
        </Text>
        <Action label="Reintentar" onPress={model.refresh} />
      </View>
    );
  return (
    <Text accessibilityLiveRegion="polite" style={styles.hint}>
      Cargando perfil…
    </Text>
  );
}
function Action({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={styles.action}>
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}
