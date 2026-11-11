import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { ProfileStatusField } from './ProfileStatusField';
import { ActivityPreferenceSelector } from './ActivityPreferenceSelector';
import { ActionToast } from '../../components/ui/ActionToast';
import { MotionView } from '../../components/ui/MotionView';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Text, View } from 'react-native';
import { usePortraitLayout } from '../../components/ui/usePortraitLayout';
import { Sheet } from '../../components/ui/Sheet';
import { Icon, IconButton } from '../../components/ui/Icon';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  PROFILE_DESCRIPTION_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  useOwnProfile,
  refreshProfileSummaries,
  useProfileEditor,
  type OwnProfile,
  type ProfileAvatarUpload,
  type ProfileReader,
  type ProfileUpdater,
  type TwoFactorAdapter,
  useOptionalUserBlocks,
} from '@discordia/shared';
import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { MobileBottomNavigation } from '../../components/ui/MobileBottomNavigation';
import { profileDescription, profileRegistrationDate } from './presentation';
import { profileStyles as styles } from './styles';
import { getMobileProfileNamesReader } from '../../core/mobileProfileNamesReader';
import { BlockedUsersPanel } from '../userBlocks/BlockedUsersPanel';
import { TwoFactorSettings } from './TwoFactorSettings';

type Props = Readonly<{
  initialEditing?: boolean;
  back: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  configurePin: () => void;
  sessionKey?: string;
  twoFactorAdapter?: TwoFactorAdapter;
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
      accessibilityState={{ disabled }}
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
      accessibilityLabel={`Avatar de ${profile.displayName}`}
      style={styles.avatarFallback}>
      <Icon name="user" color="#C9C4FF" size={48} />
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
  const { pickerBusy, pickerError, chooseAvatar } = useAvatarPicker(editor, pickAvatar);
  const changed =
    editor.values.displayName !== profile.displayName ||
    editor.values.description !== (profile.description ?? '') ||
    (editor.values.customStatus ?? '').trim() !== (profile.customStatus ?? '') ||
    Boolean(editor.values.avatar);
  return (
    <Sheet title="Editar perfil" close={cancel} locked={editor.busy || pickerBusy}>
      <View style={styles.form} accessibilityLabel="Editar perfil">
        <ProfileAvatarField
          editor={editor}
          profile={profile}
          pickerBusy={pickerBusy}
          pickerError={pickerError}
          chooseAvatar={chooseAvatar}
        />
        <ProfileStatusField editor={editor} />
        <ProfileNameField editor={editor} />
        <ProfileDescriptionField editor={editor} />
        {editor.formError && (
          <Text accessibilityRole="alert" style={styles.error}>
            {editor.formError}
          </Text>
        )}
        <ProfileEditActions
          editor={editor}
          cancel={cancel}
          pickerBusy={pickerBusy}
          changed={changed}
        />
      </View>
    </Sheet>
  );
}

function ProfileDetails({
  profile,
  reader,
  updater,
  pickAvatar,
  initialEditing = false,
}: {
  initialEditing?: boolean;
  profile: OwnProfile;
  reader?: ProfileReader;
  updater?: ProfileUpdater;
  pickAvatar?: () => Promise<ProfileAvatarUpload | undefined>;
}) {
  const { visibleProfile, editing, notice, setNotice, setEditing, updated } =
    useDisplayedProfile(profile, initialEditing);

  return (
    <>
      <View
        collapsable={false}
        style={[
          styles.body,
          editing &&
            Platform.OS === 'android' &&
            Number(Platform.Version) >= 31 && { filter: [{ blur: 6 }] },
        ]}
        pointerEvents={editing ? 'none' : 'auto'}
        importantForAccessibility={editing ? 'no-hide-descendants' : 'auto'}>
        <ProfileIdentity profile={visibleProfile} />
        {reader && updater && (
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        )}
        <ProfileInformation
          profile={visibleProfile}
          available={Boolean(updater && pickAvatar)}
          notice={notice}
          edit={() => {
            setNotice('');
            setEditing(true);
          }}
        />
      </View>
      {editing && updater && pickAvatar && (
        <ProfileEditForm
          profile={visibleProfile}
          updater={updater}
          pickAvatar={pickAvatar}
          cancel={() => setEditing(false)}
          updated={updated}
        />
      )}
    </>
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
      reader={reader}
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
  configurePin,
  sessionKey,
  twoFactorAdapter,
  reader,
  updater,
  pickAvatar,
}: Props) {
  const portrait = usePortraitLayout();
  const userBlocks = useOptionalUserBlocks();
  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAwareScrollView
        contentContainerStyle={[styles.content, portrait && styles.portraitContent]}>
        <MotionView style={styles.card}>
          <View style={[styles.header, styles.dialogHeader]}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.caption}>Discordia</Text>
              <Text accessibilityRole="header" style={styles.title}>
                Mi perfil
              </Text>
            </View>
            <IconButton icon="close" label="Volver a los servidores" onPress={back} />
          </View>
          <ProfileContent
            reader={reader}
            updater={updater}
            pickAvatar={pickAvatar}
            initialEditing={initialEditing}
          />
          {userBlocks && (
            <View style={styles.body}>
              <BlockedUsersPanel namesReader={getMobileProfileNamesReader()} />
            </View>
          )}
          <View style={[styles.footer, { padding: 16, paddingTop: 0 }]}>
            {twoFactorAdapter ? (
              <View style={styles.securitySettings}>
                <TwoFactorSettings adapter={twoFactorAdapter} sessionKey={sessionKey} />
              </View>
            ) : null}
            <View style={styles.securitySettings}>
              <Text accessibilityRole="header" style={styles.subtitle}>
                Seguridad
              </Text>
              <Text style={styles.hint}>
                Configurá un acceso rápido ligado a esta instalación.
              </Text>
              <ProfileButton
                title="Configurar o cambiar PIN"
                disabled={logoutBusy}
                onPress={configurePin}
              />
            </View>
            {Boolean(logoutError) && <ActionToast message={logoutError} />}
            <ProfileButton
              title={logoutBusy ? 'Cerrando sesión…' : 'Cerrar sesión'}
              disabled={logoutBusy}
              onPress={logout}
            />
          </View>
        </MotionView>
      </KeyboardAwareScrollView>
      {!portrait && (
        <MobileBottomNavigation
          active="profile"
          navigate={destination => {
            if (destination === 'servers') back();
          }}
        />
      )}
    </SafeAreaView>
  );
}

function useAvatarPicker(
  editor: ReturnType<typeof useProfileEditor>,
  pickAvatar: () => Promise<ProfileAvatarUpload | undefined>,
) {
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

  return { pickerBusy, pickerError, chooseAvatar };
}

function ProfileAvatarField({
  editor,
  profile,
  pickerBusy,
  pickerError,
  chooseAvatar,
}: {
  editor: ReturnType<typeof useProfileEditor>;
  profile: OwnProfile;
  pickerBusy: boolean;
  pickerError: string;
  chooseAvatar: () => Promise<void>;
}) {
  const avatarUri =
    editor.values.avatar && 'uri' in editor.values.avatar
      ? editor.values.avatar.uri
      : undefined;
  return (
    <>
      <View style={styles.avatarEditor}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Elegir foto de perfil"
          disabled={pickerBusy || editor.busy}
          onPress={() => void chooseAvatar()}>
          {avatarUri ? (
            <Image source={{ uri: avatarUri }} style={styles.avatar} />
          ) : (
            <ProfileAvatar profile={profile} />
          )}
          <View style={styles.avatarPencil}>
            <Icon name="edit" size={18} />
          </View>
        </Pressable>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.label}>Foto de perfil</Text>
          <Text style={styles.hint}>
            {pickerBusy ? 'Abriendo fotos…' : 'JPG, PNG o WebP · Hasta 5 MB'}
          </Text>
        </View>
      </View>
      {(pickerError || editor.errors.avatar) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {pickerError || editor.errors.avatar}
        </Text>
      )}
    </>
  );
}

function ProfileNameField({ editor }: { editor: ReturnType<typeof useProfileEditor> }) {
  return (
    <>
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
    </>
  );
}

function ProfileDescriptionField({
  editor,
}: {
  editor: ReturnType<typeof useProfileEditor>;
}) {
  return (
    <>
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
    </>
  );
}

function ProfileIdentity({ profile }: { profile: OwnProfile }) {
  return (
    <View style={styles.identity} accessibilityLabel="Identidad del perfil">
      <ProfileAvatar profile={profile} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text accessibilityRole="header" style={styles.name}>
          {profile.displayName}
        </Text>
        {profile.customStatus ? (
          <Text style={styles.hint}>{profile.customStatus}</Text>
        ) : null}
        <Text style={styles.caption}>Mi cuenta</Text>
      </View>
    </View>
  );
}

function ProfileInformation({
  profile,
  available,
  notice,
  edit,
}: {
  profile: OwnProfile;
  available: boolean;
  notice: string;
  edit: () => void;
}) {
  return (
    <View style={styles.information} accessibilityLabel="Información del perfil">
      <Text accessibilityRole="header" style={styles.subtitle}>
        Acerca de mí
      </Text>
      <Text style={styles.text}>{profileDescription(profile.description)}</Text>
      <View style={styles.metadata}>
        <Text style={styles.label}>Miembro desde</Text>
        <Text style={styles.text}>{profileRegistrationDate(profile.registeredAt)}</Text>
      </View>
      <ProfileButton title="Editar perfil" disabled={!available} primary onPress={edit} />
      {!available && (
        <Text style={styles.hint}>La edición no está disponible en este entorno.</Text>
      )}
      {Boolean(notice) && <ActionToast message={notice} tone="success" />}
    </View>
  );
}

function ProfileEditActions({
  editor,
  cancel,
  pickerBusy,
  changed,
}: {
  editor: ReturnType<typeof useProfileEditor>;
  cancel: () => void;
  pickerBusy: boolean;
  changed: boolean;
}) {
  return (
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
          disabled={editor.busy || pickerBusy || !changed}
          primary
          onPress={() => void editor.submit()}
        />
      </View>
    </View>
  );
}

/** Keep acknowledged edits visible until an authoritative reader replaces this profile. */
function useDisplayedProfile(profile: OwnProfile, initialEditing: boolean) {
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
    refreshProfileSummaries(true);
    setVisibleProfile(next);
    setEditing(false);
    setNotice('Perfil actualizado correctamente.');
  }

  return { visibleProfile, editing, notice, setNotice, setEditing, updated };
}
