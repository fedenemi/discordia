import { MotionView } from '../../components/ui/MotionView';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  PROFILE_DESCRIPTION_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  useOwnProfile,
  useProfileEditor,
  type OwnProfile,
  type ProfileAvatarUpload,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { MobileBottomNavigation } from '../../components/ui/MobileBottomNavigation';
import {
  profileDescription,
  profileInitials,
  profileRegistrationDate,
} from './presentation';
import { profileStyles as styles } from './styles';

type Props = Readonly<{
  initialEditing?: boolean;
  back: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  reader?: ProfileReader;
  updater?: ProfileUpdater;
  pickAvatar?: () => Promise<ProfileAvatarUpload | undefined>;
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

function ProfileEditForm({
  profile,
  updater,
  pickAvatar,
  cancel,
  updated,
}: {
  profile: OwnProfile;
  updater: ProfileUpdater;
  pickAvatar: () => Promise<ProfileAvatarUpload | undefined>;
  cancel: () => void;
  updated: (profile: OwnProfile) => void;
}) {
  const editor = useProfileEditor(profile, updater, updated);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');

  async function chooseAvatar() {
    if (pickerBusy || editor.busy) return;
    setPickerBusy(true);
    setPickerError('');
    try {
      const avatar = await pickAvatar();
      if (avatar) editor.setField('avatar', avatar);
    } catch (error) {
      setPickerError(
        error instanceof Error
          ? error.message
          : 'No pudimos elegir la imagen. Intentá nuevamente.',
      );
    } finally {
      setPickerBusy(false);
    }
  }

  return (
    <View style={styles.form} accessibilityLabel="Editar perfil">
      <View style={styles.field}>
        <Text style={styles.label}>Nombre</Text>
        <TextInput
          accessibilityLabel="Nombre"
          autoCapitalize="words"
          editable={!editor.busy}
          maxLength={PROFILE_NAME_MAX_LENGTH + 1}
          onChangeText={value => editor.setField('displayName', value)}
          style={styles.input}
          value={editor.values.displayName}
        />
        {editor.errors.displayName && (
          <Text accessibilityRole="alert" style={styles.error}>
            {editor.errors.displayName}
          </Text>
        )}
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>Descripción</Text>
        <TextInput
          accessibilityLabel="Descripción"
          editable={!editor.busy}
          maxLength={PROFILE_DESCRIPTION_MAX_LENGTH + 1}
          multiline
          onChangeText={value => editor.setField('description', value)}
          style={[styles.input, styles.textarea]}
          textAlignVertical="top"
          value={editor.values.description}
        />
        <Text style={styles.hint}>
          {editor.values.description.length}/{PROFILE_DESCRIPTION_MAX_LENGTH}
        </Text>
        {editor.errors.description && (
          <Text accessibilityRole="alert" style={styles.error}>
            {editor.errors.description}
          </Text>
        )}
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>Foto de perfil</Text>
        <ProfileButton
          title={pickerBusy ? 'Abriendo fotos…' : 'Elegir imagen'}
          disabled={pickerBusy || editor.busy}
          onPress={() => void chooseAvatar()}
        />
        <Text style={styles.hint}>JPG, PNG o WebP de hasta 5 MB.</Text>
        {editor.values.avatar && (
          <Text style={styles.selectedFile}>{editor.values.avatar.fileName}</Text>
        )}
        {(pickerError || editor.errors.avatar) && (
          <Text accessibilityRole="alert" style={styles.error}>
            {pickerError || editor.errors.avatar}
          </Text>
        )}
      </View>
      {editor.formError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {editor.formError}
        </Text>
      )}
      <View style={styles.formActions}>
        <View style={styles.formAction}>
          <ProfileButton
            title="Cancelar"
            disabled={editor.busy || pickerBusy}
            onPress={cancel}
          />
        </View>
        <View style={styles.formAction}>
          <ProfileButton
            title={editor.busy ? 'Guardando…' : 'Guardar cambios'}
            disabled={editor.busy || pickerBusy}
            primary
            onPress={() => void editor.submit()}
          />
        </View>
      </View>
    </View>
  );
}

function ProfileDetails({
  profile,
  updater,
  pickAvatar,
  initialEditing = false,
}: {
  initialEditing?: boolean;
  profile: OwnProfile;
  updater?: ProfileUpdater;
  pickAvatar?: () => Promise<ProfileAvatarUpload | undefined>;
}) {
  const [visibleProfile, setVisibleProfile] = useState(profile);
  const [editing, setEditing] = useState(initialEditing);
  const [notice, setNotice] = useState('');
  const previousProfile = useRef(profile);

  useEffect(() => {
    if (previousProfile.current === profile) return;
    previousProfile.current = profile;
    setVisibleProfile(profile);
    setEditing(false);
    setNotice('');
  }, [profile]);

  function updated(next: OwnProfile) {
    setVisibleProfile(next);
    setEditing(false);
    setNotice('Perfil actualizado correctamente.');
  }

  return (
    <View style={styles.body}>
      <View style={styles.identity} accessibilityLabel="Identidad del perfil">
        <ProfileAvatar profile={visibleProfile} />
        <Text accessibilityRole="header" style={styles.name}>
          {visibleProfile.displayName}
        </Text>
        <Text style={styles.caption}>Tu espacio en Discordia</Text>
      </View>
      <View style={styles.information} accessibilityLabel="Información del perfil">
        <Text accessibilityRole="header" style={styles.subtitle}>
          Acerca de mí
        </Text>
        {editing && updater && pickAvatar ? (
          <ProfileEditForm
            profile={visibleProfile}
            updater={updater}
            pickAvatar={pickAvatar}
            cancel={() => setEditing(false)}
            updated={updated}
          />
        ) : (
          <>
            <Text style={styles.text}>
              {profileDescription(visibleProfile.description)}
            </Text>
            <View style={styles.metadata}>
              <Text style={styles.label}>Miembro desde</Text>
              <Text style={styles.text}>
                {profileRegistrationDate(visibleProfile.registeredAt)}
              </Text>
            </View>
            <ProfileButton
              title="Editar perfil"
              disabled={!updater || !pickAvatar}
              primary
              onPress={() => {
                setNotice('');
                setEditing(true);
              }}
            />
            {(!updater || !pickAvatar) && (
              <Text style={styles.hint}>
                La edición no está disponible en este entorno.
              </Text>
            )}
            {Boolean(notice) && (
              <Text accessibilityLiveRegion="polite" style={styles.success}>
                {notice}
              </Text>
            )}
          </>
        )}
      </View>
    </View>
  );
}

function ProfileContent({
  reader,
  updater,
  pickAvatar,
  initialEditing,
}: Pick<Props, 'reader' | 'updater' | 'pickAvatar' | 'initialEditing'>) {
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
  return (
    <ProfileDetails
      profile={state.profile}
      updater={updater}
      pickAvatar={pickAvatar}
      initialEditing={initialEditing}
    />
  );
}

export function ProfileScreen({
  initialEditing,
  back,
  logout,
  logoutBusy,
  logoutError,
  reader,
  updater,
  pickAvatar,
}: Props) {
  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAwareScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.brand}>Discordia / Perfil</Text>
        </View>
        <MotionView style={styles.card}>
          <View style={styles.cover}>
            <Text style={styles.eyebrow}>TU CUENTA</Text>
            <Text accessibilityRole="header" style={styles.title}>
              Mi perfil
            </Text>
          </View>
          <ProfileContent
            reader={reader}
            updater={updater}
            pickAvatar={pickAvatar}
            initialEditing={initialEditing}
          />
        </MotionView>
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
      </KeyboardAwareScrollView>
      <MobileBottomNavigation
        active="profile"
        navigate={destination => {
          if (destination === 'servers') back();
        }}
      />
    </SafeAreaView>
  );
}
