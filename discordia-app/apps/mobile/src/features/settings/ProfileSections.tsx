import {
  ACTIVITY_PREFERENCE_OPTIONS,
  PROFILE_DESCRIPTION_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  useActivityPreference,
  useProfileEditor,
  type OwnProfile,
  type ProfileAvatarUpload,
} from '@discordia/shared';
import * as ImagePicker from 'expo-image-picker';
import { View } from 'react-native';

import { Avatar, Button, Field, LinkText, Skeleton } from '../../design/primitives';
import { SheetAction } from '../../design/Sheet';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { readOwnProfile, updateOwnProfile } from '../../platform/services';

/** Let the user pick one image and describe it the way the upload needs. */
async function pickAvatar(): Promise<ProfileAvatarUpload | undefined> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 0.9,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return undefined;
  return {
    uri: asset.uri,
    fileName: asset.fileName ?? 'avatar.jpg',
    mimeType: asset.mimeType ?? 'image/jpeg',
    fileSize: asset.fileSize,
  };
}

type AvatarRowProps = {
  name: string;
  uri: string | null;
  error?: string;
  onPicked: (avatar: ProfileAvatarUpload) => void;
};

function AvatarRow({ name, uri, error, onPicked }: AvatarRowProps) {
  const { colors, spacing } = useTheme();
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <Avatar name={name || '?'} uri={uri} size={64} />
        <LinkText
          label="Cambiar foto"
          onPress={() => void pickAvatar().then(avatar => avatar && onPicked(avatar))}
        />
      </View>
      {error ? <Text style={{ color: colors.danger }}>{error}</Text> : null}
    </>
  );
}

type EditorProps = {
  profile: OwnProfile;
  onSaved: (profile: OwnProfile) => void;
};

/**
 * Edit the own profile. Only changed fields are sent; the avatar is uploaded
 * with the same request, and validation (lengths, image type and size) comes
 * from the shared editor so both clients refuse the same input.
 */
export function ProfileEditor({ profile, onSaved }: EditorProps) {
  const { colors, spacing } = useTheme();
  const form = useProfileEditor(profile, updateOwnProfile, onSaved);
  const { values } = form;
  const picked = values.avatar && 'uri' in values.avatar ? values.avatar.uri : null;
  return (
    <View style={{ gap: spacing.md }}>
      <AvatarRow
        name={values.displayName}
        uri={picked ?? profile.avatarUrl}
        error={form.errors.avatar}
        onPicked={avatar => form.setField('avatar', avatar)}
      />
      <Field
        label="Nombre"
        value={values.displayName}
        onChangeText={value => form.setField('displayName', value)}
        error={form.errors.displayName}
        maxLength={PROFILE_NAME_MAX_LENGTH}
      />
      <Field
        label="Estado personalizado"
        value={values.customStatus ?? ''}
        onChangeText={value => form.setField('customStatus', value)}
        error={form.errors.customStatus}
      />
      <Field
        label="Descripción"
        value={values.description}
        onChangeText={value => form.setField('description', value)}
        error={form.errors.description}
        maxLength={PROFILE_DESCRIPTION_MAX_LENGTH}
        multiline
      />
      {form.formError ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {form.formError}
        </Text>
      ) : null}
      <Button label="Guardar" busy={form.busy} onPress={() => void form.submit()} />
    </View>
  );
}

/**
 * How the user appears to others. After a write whose outcome is unknown the
 * options stay disabled until a read confirms the stored value, so the screen
 * never claims a preference the server may not have.
 */
export function ActivitySection() {
  const { colors, spacing } = useTheme();
  const activity = useActivityPreference(readOwnProfile, updateOwnProfile);
  if (activity.loading && !activity.preference) return <Skeleton height={40} />;
  const locked = activity.saving || activity.uncertain || !activity.preference;
  return (
    <View style={{ gap: spacing.sm }}>
      {ACTIVITY_PREFERENCE_OPTIONS.map(option => (
        <SheetAction
          key={option.value}
          label={option.label}
          detail={undefined}
          selected={activity.preference === option.value}
          disabled={locked}
          onPress={() => void activity.save(option.value)}
        />
      ))}
      <Text style={{ color: colors.textFaint }}>
        {ACTIVITY_PREFERENCE_OPTIONS.find(option => option.value === activity.preference)
          ?.description ?? 'No pudimos leer tu preferencia.'}
      </Text>
      {activity.error ? (
        <Text style={{ color: colors.danger }}>{activity.error}</Text>
      ) : null}
      {activity.uncertain || !activity.preference ? (
        <Button
          variant="ghost"
          label="Comprobar"
          onPress={() => void activity.refresh()}
        />
      ) : null}
    </View>
  );
}
