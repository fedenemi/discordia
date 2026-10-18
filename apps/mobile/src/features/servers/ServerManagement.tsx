import { MotionView } from '../../components/ui/MotionView';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../components/ui/theme';

export type ManagementSection =
  'channels' | 'roles' | 'members' | 'invitations' | 'moderation';
const sections = [
  ['channels', 'Canales'],
  ['roles', 'Roles y permisos'],
  ['members', 'Miembros'],
  ['invitations', 'Invitaciones'],
  ['moderation', 'Moderación'],
] as const;

/** Keep operation owners mounted while switching management presentation.
 * Hidden sections are excluded from native accessibility. The feature owners
 * retain responsibility for drafts, uncertain writes and session retirement.
 */
type Props = Record<ManagementSection, ReactNode> & {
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
      style={!active && styles.hidden}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}>
      <Text accessibilityRole="header" style={styles.heading}>
        Administrar servidor
      </Text>
      <ManagementNavigation active={active} select={select} />
      {sections
        .filter(([id]) => visited.has(id))
        .map(([id]) => (
          <MotionView
            active={active === id}
            key={id}
            style={[styles.content, active !== id && styles.hidden]}
            accessibilityElementsHidden={active !== id}
            importantForAccessibility={active === id ? 'auto' : 'no-hide-descendants'}>
            {props[id]}
          </MotionView>
        ))}
      <Pressable
        accessibilityRole="button"
        onPress={() => select()}
        style={styles.button}>
        <Text style={styles.label}>Volver a los canales</Text>
      </Pressable>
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

function ManagementNavigation({ active, select }: Pick<Props, 'active' | 'select'>) {
  return (
    <View style={styles.navigation}>
      {sections.map(([id, label]) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityState={{ selected: active === id }}
          onPress={() => select(id)}
          style={[styles.button, active === id && styles.selected]}>
          <Text style={styles.label}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  heading: {
    color: theme.colors.text,
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 12,
  },
  navigation: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  button: {
    minHeight: 48,
    justifyContent: 'center',
    padding: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.raised,
  },
  selected: {
    backgroundColor: theme.colors.brandSoft,
    borderWidth: 1,
    borderColor: theme.colors.brand,
  },
  label: { color: theme.colors.text, fontWeight: '600', fontSize: 15 },
  content: { gap: 12, marginBottom: 12 },
});
