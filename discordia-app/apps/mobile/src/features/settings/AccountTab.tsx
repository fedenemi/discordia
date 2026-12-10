import {
  formatRegistrationDate,
  getOwnActivityLabel,
  getPresencePresentation,
  setAuthenticatedUser,
  useActionToasts,
  useAuthSession,
  useOwnProfile,
  usePresence,
  usePushSettings,
  type OwnProfile,
} from '@discordia/shared';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { Avatar, Button, LinkText, ToggleRow } from '../../design/primitives';
import { Sheet, SheetAction } from '../../design/Sheet';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { pushSettingsAdapter } from '../../platform/push';
import { readOwnProfile } from '../../platform/services';
import { PinSettings, type PinSettingsProps } from '../auth/PinViews';
import { ActivitySection, ProfileEditor } from './ProfileSections';
import { BlockedUsersSection, TwoFactorSection } from './SecuritySections';

type Section = 'profile' | 'activity' | 'two-factor' | 'blocks';

const TITLES: Record<Section, string> = {
  profile: 'Editar perfil',
  activity: 'Estado de actividad',
  'two-factor': 'Verificación en dos pasos',
  blocks: 'Usuarios bloqueados',
};

type OwnState = ReturnType<typeof useOwnProfile>;

/**
 * Who is signed in: photo, name, the activity status in force, the custom
 * status and the account email. The name falls back to the session label until
 * the profile has been read.
 */
function Identity({ profile }: { profile?: OwnProfile }) {
  const { colors, spacing, fontSize } = useTheme();
  const { user, session } = useAuthSession();
  const userId = session?.identity.userId;
  const presence = usePresence(userId ? [userId] : []);
  const status = userId ? presence.statuses.get(userId.toLowerCase()) : undefined;
  const name = profile?.displayName ?? (user?.displayName || 'Tu cuenta');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Avatar
        name={name}
        uri={profile?.avatarUrl}
        size={56}
        presence={getPresencePresentation(status).status}
      />
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{
            color: colors.textStrong,
            fontSize: fontSize('heading'),
            fontWeight: '800',
          }}>
          {name}
        </Text>
        {profile ? (
          <Text numberOfLines={1} style={{ color: colors.textMuted }}>
            {getOwnActivityLabel(profile.activityPreference, status)}
          </Text>
        ) : null}
        {profile?.customStatus ? (
          <Text numberOfLines={1} style={{ color: colors.text }}>
            {profile.customStatus}
          </Text>
        ) : null}
        {user?.email ? (
          <Text numberOfLines={1} style={{ color: colors.textMuted }}>
            {user.email}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** The rest of the own profile: the description and the registration date. */
function About({ profile }: { profile: OwnProfile }) {
  const { colors } = useTheme();
  const since = formatRegistrationDate(profile.registeredAt);
  return (
    <>
      <Text style={{ color: profile.description ? colors.text : colors.textFaint }}>
        {profile.description || 'Todavía no escribiste una descripción.'}
      </Text>
      {since ? (
        <Text style={{ color: colors.textFaint }}>{`Miembro desde el ${since}`}</Text>
      ) : null}
    </>
  );
}

/** Push switch; absent in builds without Firebase or when the server has push off. */
function PushToggle() {
  const { colors } = useTheme();
  const push = usePushSettings(pushSettingsAdapter);
  if (push.status === 'hidden' || push.status === 'loading') return null;
  if (push.status === 'error') {
    return (
      <Button variant="ghost" label="Reintentar notificaciones" onPress={push.retry} />
    );
  }
  return (
    <>
      <ToggleRow
        label="Notificaciones push"
        detail="Menciones y mensajes directos en este dispositivo."
        value={push.enabled}
        disabled={push.pending}
        onChange={push.setEnabled}
      />
      {push.error ? <Text style={{ color: colors.danger }}>{push.error}</Text> : null}
    </>
  );
}

type SectionSheetProps = {
  section?: Section;
  own: OwnState;
  onClose: () => void;
  onSaved: (profile: OwnProfile) => void;
};

function SectionSheet({ section, own, onClose, onSaved }: SectionSheetProps) {
  const { profile } = own;
  return (
    <Sheet
      open={Boolean(section)}
      title={section ? TITLES[section] : ''}
      onClose={onClose}>
      {section === 'profile' && profile ? (
        <ProfileEditor profile={profile} onSaved={onSaved} />
      ) : null}
      {section === 'activity' ? <ActivitySection /> : null}
      {section === 'two-factor' ? <TwoFactorSection /> : null}
      {section === 'blocks' ? <BlockedUsersSection /> : null}
    </Sheet>
  );
}

type LinksProps = { ready: boolean; onOpen: (section: Section) => void };

function SectionLinks({ ready, onOpen }: LinksProps) {
  return (
    <>
      <SheetAction
        icon="edit"
        label={TITLES.profile}
        disabled={!ready}
        onPress={() => onOpen('profile')}
      />
      <SheetAction
        icon="smile"
        label={TITLES.activity}
        onPress={() => onOpen('activity')}
      />
      <SheetAction
        icon="lock"
        label={TITLES['two-factor']}
        onPress={() => onOpen('two-factor')}
      />
      <SheetAction icon="block" label={TITLES.blocks} onPress={() => onOpen('blocks')} />
    </>
  );
}

export type AccountTabProps = {
  onLogOut: () => void;
  pin: Omit<PinSettingsProps, 'userId'>;
};

function ProfileReadError({ onRetry }: { onRetry: () => void }) {
  const { colors, spacing } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ color: colors.danger }}>No pudimos cargar tu perfil.</Text>
      <LinkText label="Reintentar" onPress={onRetry} />
    </View>
  );
}

/**
 * The "Vos" tab: the own profile as a read-only summary, then every account
 * setting. Each section opens in a sheet whose body mounts on open, so secrets
 * shown there (a 2FA key, recovery codes) are discarded when it closes.
 */
export function AccountTab({ onLogOut, pin }: AccountTabProps) {
  const { spacing, toggle, name } = useTheme();
  const { user, session } = useAuthSession();
  const own = useOwnProfile(readOwnProfile);
  const publish = useActionToasts()?.publish;
  const [section, setSection] = useState<Section>();

  function saved(profile: OwnProfile) {
    // The session label follows the profile so every screen shows the new name.
    if (user) setAuthenticatedUser({ ...user, displayName: profile.displayName });
    own.accept(profile);
    setSection(undefined);
    publish?.('Perfil guardado.', 'success');
  }

  function close() {
    // The activity preference is a profile field that changes without a
    // profile event, so the summary reads it again when its sheet closes.
    if (section === 'activity') own.retry();
    setSection(undefined);
  }

  return (
    <Animated.View entering={FadeIn.duration(160)} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ gap: spacing.md, padding: spacing.lg }}>
        <Identity profile={own.profile} />
        {own.profile ? <About profile={own.profile} /> : null}
        {own.state.status === 'error' ? <ProfileReadError onRetry={own.retry} /> : null}
        <SectionLinks ready={Boolean(own.profile)} onOpen={setSection} />
        <PushToggle />
        <PinSettings {...pin} userId={session?.identity.userId ?? ''} />
        <Button
          variant="ghost"
          label={name === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro'}
          onPress={toggle}
        />
        <Button variant="ghost" label="Cerrar sesión" onPress={onLogOut} />
      </ScrollView>
      <SectionSheet section={section} own={own} onClose={close} onSaved={saved} />
    </Animated.View>
  );
}
