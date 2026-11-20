import type {
  NavigationUnavailableReason,
  ServerDetail,
  ServerUnreadSnapshot,
  VoiceChannelPresence,
} from '@discordia/shared';
import { StyleSheet, View } from 'react-native';

import { Icon, type IconName } from '../../design/icons';
import { Button, PressableScale, Skeleton } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { ChannelList, type ListGroup } from '../../shell/Drawer';
import type { Pane } from '../../shell/paneMath';
import { groupChannels } from './navigationModel';
import { channelBadge } from './unreadModel';

/** What `useServerDetail` reports for the selected server. */
export type NavigationView = Readonly<{
  data?: ServerDetail;
  loading: boolean;
  error: string;
  stale: boolean;
  accessDenied: boolean;
  unavailableReason?: NavigationUnavailableReason;
  retry: () => void;
}>;

const LOST_ACCESS: Record<NavigationUnavailableReason, string> = {
  forbidden: 'Ya no tenés acceso a este servidor.',
  server_deleted: 'Este servidor fue eliminado.',
  server_suspended: 'Este servidor está suspendido.',
};

/** Centred explanation with an optional action, for empty and failed panes. */
export function Notice({
  text,
  action,
  onAction,
}: {
  text: string;
  action?: string;
  onAction?: () => void;
}) {
  const { colors, spacing } = useTheme();
  return (
    <View style={[styles.notice, { gap: spacing.md, padding: spacing.lg }]}>
      <Text style={{ color: colors.textMuted, textAlign: 'center' }}>{text}</Text>
      {action && onAction ? (
        <Button variant="ghost" label={action} onPress={onAction} />
      ) : null}
    </View>
  );
}

export type VoiceRosters = Readonly<Record<string, VoiceChannelPresence | undefined>>;

function toGroups(
  detail: ServerDetail,
  snapshot: ServerUnreadSnapshot | undefined,
  voice: VoiceRosters,
): ListGroup[] {
  return groupChannels(detail).map(group => ({
    id: group.id,
    name: group.name,
    channels: group.channels.map(channel => ({
      id: channel.id,
      name: channel.name,
      kind: channel.kind,
      ...channelBadge(snapshot, channel.id),
      occupants: voice[channel.id]?.participants.map(person => ({
        id: person.participant_id,
        name: person.displayName,
        avatarUrl: person.avatarUrl,
        muted: person.muted,
      })),
    })),
  }));
}

const NO_VOICE: VoiceRosters = {};

type ChannelPaneProps = {
  /** Undefined when the user is in no server yet. */
  view?: NavigationView;
  snapshot?: ServerUnreadSnapshot;
  /** Rosters of the server's voice channels, by channel id. */
  voice?: VoiceRosters;
  selected?: string;
  onSelect: (channelId: string) => void;
  onActions: (channelId: string) => void;
  onAddChannel: (groupId: string | null) => void;
  onAddServer: () => void;
};

/**
 * The channel column of the left drawer in each of its states. Navigation that
 * was already on screen stays visible while a refresh is pending or failed
 * ("stale"); only a first load shows skeletons and only lost access replaces
 * the list, because the server itself said the member may no longer see it.
 */
export function ChannelPane(props: ChannelPaneProps) {
  const { spacing } = useTheme();
  const { view } = props;
  if (!view) {
    return (
      <Notice
        text="Todavía no estás en ningún servidor. Creá uno o unite con una invitación."
        action="Sumar un servidor"
        onAction={props.onAddServer}
      />
    );
  }
  if (view.accessDenied || view.unavailableReason) {
    return <Notice text={LOST_ACCESS[view.unavailableReason ?? 'forbidden']} />;
  }
  if (!view.data) {
    return view.loading ? (
      <View style={{ gap: spacing.md, padding: spacing.md }}>
        <Skeleton width="40%" />
        <Skeleton height={20} />
        <Skeleton height={20} width="80%" />
        <Skeleton height={20} width="65%" />
      </View>
    ) : (
      <Notice
        text={view.error || 'No pudimos cargar los canales.'}
        action="Reintentar"
        onAction={view.retry}
      />
    );
  }
  return (
    <ChannelList
      groups={toGroups(view.data, props.snapshot, props.voice ?? NO_VOICE)}
      selected={props.selected}
      onSelect={props.onSelect}
      onActions={props.onActions}
      onAddChannel={props.onAddChannel}
    />
  );
}

type TopBarProps = {
  title: string;
  /** Channel kind marker drawn before the title. */
  icon?: IconName;
  subtitle?: string;
  onOpen: (pane: Pane) => void;
};

export function TopBar({ title, icon, subtitle, onOpen }: TopBarProps) {
  const { colors, layout, spacing, fontSize } = useTheme();
  return (
    <View
      style={[
        styles.topBar,
        {
          height: layout.nativeRowHeight + spacing.sm,
          paddingHorizontal: spacing.md,
          gap: spacing.md,
          borderBottomColor: colors.border,
        },
      ]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel="Abrir canales"
        hitSlop={8}
        onPress={() => onOpen('left')}>
        <Icon name="menu" size={22} color={colors.textMuted} />
      </PressableScale>
      <View style={{ flex: 1 }}>
        <View style={[styles.title, { gap: spacing.xs }]}>
          {icon ? <Icon name={icon} size={18} color={colors.textMuted} /> : null}
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: colors.textStrong,
              fontSize: fontSize('title'),
              fontWeight: '800',
            }}>
            {title}
          </Text>
        </View>
        {subtitle ? (
          <Text
            numberOfLines={1}
            style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel="Abrir búsqueda"
        hitSlop={8}
        onPress={() => onOpen('right')}>
        <Icon name="search" size={22} color={colors.textMuted} />
      </PressableScale>
    </View>
  );
}

/** Placeholder for the member list, which arrives with server administration. */
export function MembersPlaceholder() {
  const { colors, spacing } = useTheme();
  return (
    <View
      style={{
        flex: 1,
        gap: spacing.md,
        padding: spacing.lg,
        backgroundColor: colors.surface1,
      }}>
      <Skeleton width="60%" />
      <Skeleton />
      <Skeleton width="80%" />
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { flexDirection: 'row', alignItems: 'center' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
