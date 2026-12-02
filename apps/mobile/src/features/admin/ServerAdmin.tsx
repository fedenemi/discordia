import type { ServerDetail } from '@discordia/shared';
import { useState, type ComponentType } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import Animated, { FadeInRight, useReducedMotion } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon } from '../../design/icons';
import { PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { Row, type AdminSectionProps } from './adminKit';
import { ChannelPermissions } from './ChannelPermissions';
import { DangerSection } from './DangerSection';
import { EmojisSection, WordsSection } from './ContentSections';
import { GeneralSection } from './GeneralSection';
import { InvitationsSection } from './InvitationsSection';
import { MembersSection } from './MembersSection';
import { MetricsSection } from './MetricsSection';
import { ModerationSection } from './ModerationSection';
import { RolesSection } from './RolesSection';

/** What the user asked to administer. */
export type AdminTarget =
  | { kind: 'settings'; serverId: string }
  | { kind: 'channel-permissions'; serverId: string; channelId: string };

type Section = {
  id: string;
  label: string;
  detail: string;
  component: ComponentType<AdminSectionProps>;
};

/**
 * Sections in display order. The list is the same for every member: hiding one
 * would only be a hint, because the server authorises each action itself and
 * answers with a clear refusal.
 */
const SECTIONS: readonly Section[] = [
  {
    id: 'general',
    label: 'General',
    detail: 'Nombre, ícono y banner',
    component: GeneralSection,
  },
  {
    id: 'roles',
    label: 'Roles',
    detail: 'Permisos y rol por defecto',
    component: RolesSection,
  },
  {
    id: 'members',
    label: 'Miembros',
    detail: 'Roles y sanciones',
    component: MembersSection,
  },
  {
    id: 'moderation',
    label: 'Moderación',
    detail: 'Bloqueos, reportes y auditoría',
    component: ModerationSection,
  },
  {
    id: 'invitations',
    label: 'Invitaciones',
    detail: 'Crear y revocar enlaces',
    component: InvitationsSection,
  },
  {
    id: 'emojis',
    label: 'Emojis',
    detail: 'Emojis propios del servidor',
    component: EmojisSection,
  },
  {
    id: 'words',
    label: 'Palabras prohibidas',
    detail: 'Filtro de mensajes',
    component: WordsSection,
  },
  {
    id: 'metrics',
    label: 'Métricas',
    detail: 'Actividad y exportación',
    component: MetricsSection,
  },
  {
    id: 'danger',
    label: 'Zona de riesgo',
    detail: 'Transferir o eliminar',
    component: DangerSection,
  },
];

function Header({ title, onBack }: { title: string; onBack: () => void }) {
  const { colors, layout, spacing, fontSize } = useTheme();
  return (
    <View
      style={[
        styles.header,
        {
          height: layout.nativeRowHeight + spacing.sm,
          gap: spacing.md,
          paddingHorizontal: spacing.md,
          borderBottomColor: colors.border,
        },
      ]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel="Volver"
        hitSlop={8}
        onPress={onBack}>
        <Icon name="back" size={24} color={colors.textMuted} />
      </PressableScale>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        style={{
          flex: 1,
          color: colors.textStrong,
          fontSize: fontSize('title'),
          fontWeight: '800',
        }}>
        {title}
      </Text>
    </View>
  );
}

export type ServerAdminProps = {
  target?: AdminTarget;
  /** Navigation of the server on screen; administration acts on it. */
  detail?: ServerDetail;
  onClose: () => void;
  onNavigationChanged: () => void;
  /** The server was deleted or handed over in a way that removes it here. */
  onGone: (serverId: string) => void;
};

type BodyProps = Omit<ServerAdminProps, 'target' | 'detail'> & {
  target: AdminTarget;
  detail: ServerDetail;
  sectionId: string | undefined;
  onSection: (id: string | undefined) => void;
};

function Body({ target, detail, sectionId, onSection, ...rest }: BodyProps) {
  const { spacing } = useTheme();
  const reduced = useReducedMotion();
  const props: AdminSectionProps = {
    detail,
    onNavigationChanged: rest.onNavigationChanged,
    // The server no longer exists for this user: leave administration first.
    onGone: () => {
      rest.onClose();
      rest.onGone(detail.id);
    },
  };
  if (target.kind === 'channel-permissions') {
    const channel = detail.channels.find(item => item.id === target.channelId);
    return channel ? <ChannelPermissions {...props} channel={channel} /> : null;
  }
  const section = SECTIONS.find(item => item.id === sectionId);
  if (!section) {
    return (
      <View style={{ gap: spacing.xs }}>
        {SECTIONS.map((item, index) => (
          <Row
            key={item.id}
            index={index}
            title={item.label}
            detail={item.detail}
            onPress={() => onSection(item.id)}
          />
        ))}
      </View>
    );
  }
  const Component = section.component;
  return (
    <Animated.View
      key={section.id}
      entering={reduced ? undefined : FadeInRight.duration(180)}
      style={{ gap: spacing.md }}>
      <Component {...props} />
    </Animated.View>
  );
}

function titleFor(target: AdminTarget, detail: ServerDetail, sectionId?: string) {
  if (target.kind === 'channel-permissions') {
    const channel = detail.channels.find(item => item.id === target.channelId);
    return `Permisos de #${channel?.name ?? 'canal'}`;
  }
  return SECTIONS.find(item => item.id === sectionId)?.label ?? detail.name;
}

/**
 * Full-screen server administration for touch: a list of sections, then the
 * chosen section. It is a native modal so the Android back button works without
 * extra wiring: back returns from a section to the list, and from the list it
 * closes. Each section mounts only while it is shown, so its shared hook state
 * starts fresh every time.
 */
export function ServerAdmin({ target, detail, onClose, ...rest }: ServerAdminProps) {
  const { colors, spacing } = useTheme();
  const [sectionId, setSectionId] = useState<string>();
  const open = Boolean(target && detail && detail.id === target.serverId);

  function back() {
    if (sectionId) setSectionId(undefined);
    else onClose();
  }

  return (
    <Modal visible={open} animationType="slide" onRequestClose={back}>
      {open && target && detail ? (
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface0 }}>
          <Header title={titleFor(target, detail, sectionId)} onBack={back} />
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={{ flex: 1 }}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: spacing.md, padding: spacing.md }}>
              <Body
                {...rest}
                onClose={onClose}
                target={target}
                detail={detail}
                sectionId={sectionId}
                onSection={setSectionId}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      ) : null}
    </Modal>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
