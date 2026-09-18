import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useOwnProfile, type OwnProfile, type ProfileReader } from '@discordia/shared';
import {
  profileDescription,
  profileInitials,
  profileRegistrationDate,
} from './presentation';
import { profileStyles as styles } from './styles';

type Props = Readonly<{
  back: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  reader?: ProfileReader;
}>;

function ProfileButton({
  title,
  onPress,
  disabled = false,
  primary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary && styles.primary,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
      ]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function ProfileAvatar({ profile }: { profile: OwnProfile }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  if (profile.avatarUrl && failedUrl !== profile.avatarUrl) {
    return (
      <Image
        accessibilityLabel={`Foto de ${profile.displayName}`}
        source={{ uri: profile.avatarUrl }}
        style={styles.avatar}
        onError={() => setFailedUrl(profile.avatarUrl ?? undefined)}
      />
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`Avatar de ejemplo de ${profile.displayName}`}
      style={styles.avatarFallback}>
      <Text style={styles.initials}>{profileInitials(profile.displayName)}</Text>
    </View>
  );
}

function ProfileDetails({ profile }: { profile: OwnProfile }) {
  return (
    <View style={styles.body}>
      <Text style={styles.demo}>
        Vista de demostración: el nombre corresponde a tu sesión; el avatar, la
        descripción y la fecha son de ejemplo.
      </Text>
      <View style={styles.identity} accessibilityLabel="Identidad del perfil">
        <ProfileAvatar profile={profile} />
        <Text accessibilityRole="header" style={styles.name}>
          {profile.displayName}
        </Text>
        <Text style={styles.caption}>Tu espacio en Discordia</Text>
      </View>
      <View style={styles.information} accessibilityLabel="Información del perfil">
        <Text accessibilityRole="header" style={styles.subtitle}>
          Acerca de mí
        </Text>
        <Text style={styles.text}>{profileDescription(profile.description)}</Text>
        <View style={styles.metadata}>
          <Text style={styles.label}>Miembro desde</Text>
          <Text style={styles.text}>{profileRegistrationDate(profile.registeredAt)}</Text>
        </View>
        <ProfileButton title="Editar perfil" disabled onPress={() => undefined} />
        <Text style={styles.hint}>
          La edición de perfil estará disponible próximamente.
        </Text>
      </View>
    </View>
  );
}

function ProfileContent({ reader }: Pick<Props, 'reader'>) {
  const { state, retry } = useOwnProfile(reader);
  if (state.status === 'loading') {
    return (
      <View style={styles.feedback} accessibilityLiveRegion="polite">
        <ActivityIndicator color="#ABA8FF" size="large" />
        <Text style={styles.text}>Cargando tu perfil…</Text>
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <View style={styles.feedback}>
        <Text accessibilityRole="alert" style={styles.error}>
          No pudimos cargar tu perfil. Intentá nuevamente.
        </Text>
        <ProfileButton title="Reintentar" onPress={retry} />
      </View>
    );
  }
  return <ProfileDetails profile={state.profile} />;
}

export function ProfileScreen({ back, logout, logoutBusy, logoutError, reader }: Props) {
  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.brand}>Discordia / Perfil</Text>
          <ProfileButton title="Volver al inicio" onPress={back} />
        </View>
        <View style={styles.card}>
          <View style={styles.cover}>
            <Text style={styles.eyebrow}>TU CUENTA</Text>
            <Text accessibilityRole="header" style={styles.title}>
              Mi perfil
            </Text>
          </View>
          <ProfileContent reader={reader} />
        </View>
        <View style={styles.footer}>
          {Boolean(logoutError) && (
            <Text accessibilityRole="alert" style={styles.error}>
              {logoutError}
            </Text>
          )}
          <ProfileButton
            title={logoutBusy ? 'Cerrando sesión…' : 'Cerrar sesión'}
            disabled={logoutBusy}
            onPress={logout}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
