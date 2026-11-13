import { MotionView } from '../../components/ui/MotionView';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import { usePortraitLayout } from '../../components/ui/usePortraitLayout';
import { theme } from '../../components/ui/theme';
import { KeyboardAwareScrollView } from '../../components/ui/KeyboardAwareScrollView';
import { admin, AdminIconButton } from './AdministrationUI';

export type ManagementSection =
  | 'notifications'
  | 'metrics'
  | 'general'
  | 'channels'
  | 'roles'
  | 'members'
  | 'invitations'
  | 'moderation'
  | 'emojis'
  | 'deletion';
const sections = [
  ['general', 'General'],
  ['channels', 'Canales'],
  ['roles', 'Roles y permisos'],
  ['members', 'Miembros'],
  ['invitations', 'Invitaciones'],
  ['moderation', 'Moderación'],
  ['deletion', 'Eliminar servidor'],
  ['metrics', 'Métricas'],
  ['emojis', 'Emojis'],
  ['notifications', 'Notificaciones'],
] as const;

/** Keep operation owners mounted while switching management presentation.
 * Hidden sections are excluded from native accessibility. The feature owners
 * retain responsibility for drafts, uncertain writes and session retirement.
 */
type Props = Record<
  Exclude<
    ManagementSection,
    'general' | 'deletion' | 'metrics' | 'emojis' | 'notifications'
  >,
  ReactNode
> & {
  notifications?: ReactNode;
  general?: ReactNode;
  emojis?: ReactNode;
  metrics?: ReactNode;
  canViewMetrics?: boolean;
  deletion?: ReactNode;
  ownershipTransfer?: ReactNode;
  canManageSettings?: boolean;
  serverName?: string;
  backEnabled?: boolean;
  active?: ManagementSection;
  select: (section?: ManagementSection) => void;
};

export function ServerManagement(props: Props) {
  const { active, select } = props;
  useManagementBack(props.backEnabled === false ? undefined : active, select);
  const [visited, setVisited] = useState<ReadonlySet<ManagementSection>>(() => new Set());
  if (active && !visited.has(active)) setVisited(new Set([...visited, active]));
  return (
    <View
      style={[
        { flex: 1, paddingHorizontal: 12, paddingTop: 12 },
        !active && styles.hidden,
      ]}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}>
      <KeyboardAwareScrollView contentContainerStyle={{ paddingBottom: 20 }}>
        <View style={[admin.row, styles.banner]}>
          <AdminIconButton
            icon="back"
            label="Volver a los canales"
            onPress={() => select()}
          />
          <View style={admin.grow}>
            <Text style={styles.eyebrow}>TU COMUNIDAD</Text>
            <Text accessibilityRole="header" style={admin.title}>
              Administrar servidor
            </Text>
            {props.serverName && <Text style={admin.muted}>{props.serverName}</Text>}
          </View>
        </View>
        <ManagementNavigation
          active={active}
          select={select}
          canManageSettings={props.canManageSettings}
          canViewMetrics={props.canViewMetrics}
          ownershipTransfer={props.ownershipTransfer}
        />
        {sections
          .filter(([id]) => visited.has(id) && (id !== 'metrics' || props.canViewMetrics))
          .map(([id]) => (
            <MotionView
              active={active === id}
              key={id}
              style={[styles.content, active !== id && styles.hidden]}
              accessibilityElementsHidden={active !== id}
              importantForAccessibility={active === id ? 'auto' : 'no-hide-descendants'}>
              <Text accessibilityRole="header" style={admin.title}>
                {sections.find(([section]) => section === id)?.[1]}
              </Text>
              {props[id]}
            </MotionView>
          ))}
      </KeyboardAwareScrollView>
    </View>
  );
}

function useManagementBack(
  active: ManagementSection | undefined,
  select: Props['select'],
) {
  useEffect(() => {
    if (!active) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      select();
      return true;
    });
    return () => subscription.remove();
  }, [active, select]);
}

function ManagementNavigation({
  active,
  select,
  canManageSettings,
  canViewMetrics,
  ownershipTransfer,
}: Pick<
  Props,
  'active' | 'select' | 'canManageSettings' | 'canViewMetrics' | 'ownershipTransfer'
>) {
  const portrait = usePortraitLayout();
  if (portrait)
    return (
      <View style={styles.portraitNavigation}>
        <ManagementNavigationGroup
          title="Configuración"
          choices={sections.filter(
            ([id]) => id === 'notifications' || (id === 'general' && canManageSettings),
          )}
          active={active}
          select={select}
        />
        <ManagementNavigationGroup
          title="Estructura del servidor"
          choices={sections.slice(1, 3)}
          active={active}
          select={select}
        />
        <ManagementNavigationGroup
          title="Comunidad"
          choices={sections.filter(
            ([id]) =>
              ['members', 'invitations', 'moderation', 'emojis'].includes(id) ||
              (id === 'metrics' && canViewMetrics),
          )}
          active={active}
          select={select}
        />
        <ManagementNavigationGroup
          title="Zona de peligro"
          before={ownershipTransfer}
          choices={sections.slice(6, 7)}
          active={active}
          select={select}
        />
      </View>
    );
  return (
    <ScrollView
      horizontal
      style={styles.navigationViewport}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.navigation}>
      {sections
        .filter(
          ([id]) =>
            (id !== 'general' || canManageSettings) &&
            (id !== 'metrics' || canViewMetrics),
        )
        .map(([id, label]) => (
          <Fragment key={id}>
            {id === 'deletion' && ownershipTransfer}
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: active === id }}
              onPress={() => select(id)}
              style={[styles.button, active === id && styles.selected]}>
              <Text style={styles.label}>{label}</Text>
            </Pressable>
          </Fragment>
        ))}
    </ScrollView>
  );
}

function ManagementNavigationGroup({
  title,
  choices,
  before,
  active,
  select,
}: Pick<Props, 'active' | 'select'> & {
  title: string;
  choices: readonly (typeof sections)[number][];
  before?: ReactNode;
}) {
  return (
    <View style={{ gap: 4 }} accessibilityRole="tablist">
      <Text style={styles.groupLabel}>{title}</Text>
      {before}
      {choices.map(([id, label]) => (
        <Pressable
          key={id}
          accessibilityRole="tab"
          accessibilityLabel={label}
          accessibilityState={{ selected: active === id }}
          onPress={() => select(id)}
          style={[styles.menuButton, active === id && styles.selected]}>
          <Text style={[styles.label, { flex: 1 }]}>{label}</Text>
          <Text accessible={false} style={admin.muted}>
            {'\u203a'}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  banner: {
    padding: 12,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 20,
    backgroundColor: theme.colors.surface,
    experimental_backgroundImage: 'linear-gradient(115deg, #262842, #151722)',
  },
  portraitNavigation: {
    padding: 8,
    gap: 16,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 20,
    backgroundColor: theme.colors.surface,
  },
  groupLabel: {
    color: theme.colors.muted,
    fontSize: 10,
    letterSpacing: 0.8,
    margin: 8,
    textTransform: 'uppercase',
  },
  menuButton: {
    minHeight: 52,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    padding: 12,
    borderWidth: 1,
    borderColor: 'transparent',
    borderRadius: 12,
  },
  heading: {
    color: theme.colors.text,
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 12,
  },
  eyebrow: {
    color: '#ABA8FF',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  navigationViewport: { flexGrow: 0, flexShrink: 0 },
  navigation: { gap: 6, paddingBottom: 12, alignItems: 'center' },
  button: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
  },
  selected: {
    backgroundColor: theme.colors.brandSoft,
    borderWidth: 1,
    borderColor: theme.colors.brand,
  },
  label: { color: theme.colors.text, fontWeight: '600', fontSize: 13 },
  content: { gap: 12, marginBottom: 12 },
});
