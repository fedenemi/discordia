import { useEffect, useMemo, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import {
  type MentionOption,
  type MentionOptionKind,
  type MentionOptionsReader,
  type MentionTarget,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  useMentionOptions,
} from '@discordia/shared';

type Item = Readonly<{
  id: string;
  kind: 'user' | 'role' | 'everyone';
  label: string;
  insertLabel: string;
  target: MentionTarget;
  badge: string;
  secondary?: string;
}>;

export type MentionSelectorProps = Readonly<{
  serverId: string;
  channelId: string;
  query: string;
  reader: MentionOptionsReader;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  roles?: readonly MentionOption[];
  onSelect: (target: MentionTarget, label: string) => void;
  onClose: () => void;
}>;

export function MentionSelector({
  serverId,
  channelId,
  query,
  reader,
  profileNamesReader,
  profileSummariesReader,
  roles,
  onSelect,
  onClose,
}: MentionSelectorProps) {
  const [kind, setKind] = useState<MentionOptionKind>('user');
  const mention = useMentionOptions(
    serverId,
    channelId,
    kind,
    reader,
    profileSummariesReader ?? profileNamesReader,
    query,
  );

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);

  const items = useMemo<readonly Item[]>(() => {
    const list: Item[] = [];
    const normalizedQuery = query.trim().toLowerCase();
    const matchesEveryone =
      'everyone'.includes(normalizedQuery) || 'todos'.includes(normalizedQuery);

    if (
      mention.canMentionEveryone &&
      (kind === 'role' || (normalizedQuery && matchesEveryone))
    ) {
      list.push({
        id: 'everyone',
        kind: 'everyone',
        label: 'everyone',
        insertLabel: 'everyone',
        target: { kind: 'everyone' },
        badge: 'Todos',
        secondary: 'Notificar a todos en el canal',
      });
    }

    for (const option of mention.options) {
      if (option.kind === 'role') {
        list.push({
          id: option.targetId,
          kind: 'role',
          label: option.name,
          insertLabel: option.name,
          target: { kind: 'role', targetId: option.targetId },
          badge: 'Rol',
        });
      } else {
        const hasCustomLabel = option.label !== option.targetId;
        list.push({
          id: option.targetId,
          kind: 'user',
          label: option.label,
          insertLabel: option.label,
          target: { kind: 'user', targetId: option.targetId },
          badge: 'Usuario',
          secondary: hasCustomLabel ? option.targetId : undefined,
        });
      }
    }

    if (mention.canMentionEveryone && roles) {
      for (const role of roles) {
        if (role.kind !== 'role') continue;
        const matchesRole =
          normalizedQuery.length === 0 ||
          role.name.toLowerCase().includes(normalizedQuery);
        if (kind === 'role' || (normalizedQuery && matchesRole)) {
          if (!list.some(item => item.id === role.targetId)) {
            list.push({
              id: role.targetId,
              kind: 'role',
              label: role.name,
              insertLabel: role.name,
              target: { kind: 'role', targetId: role.targetId },
              badge: 'Rol',
            });
          }
        }
      }
    }

    return list;
  }, [mention.options, mention.canMentionEveryone, kind, query, roles]);

  return (
    <View accessibilityLabel="Sugerencias de menciones" style={s.container}>
      <View style={s.header}>
        {mention.canMentionEveryone ? (
          <View style={s.tabs}>
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel="Menciones a miembros"
              accessibilityState={{ selected: kind === 'user' }}
              onPress={() => setKind('user')}
              style={[s.tab, kind === 'user' && s.tabActive]}>
              <Text
                allowFontScaling
                style={[s.tabText, kind === 'user' && s.tabTextActive]}>
                Miembros
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel="Menciones a roles"
              accessibilityState={{ selected: kind === 'role' }}
              onPress={() => setKind('role')}
              style={[s.tab, kind === 'role' && s.tabActive]}>
              <Text
                allowFontScaling
                style={[s.tabText, kind === 'role' && s.tabTextActive]}>
                Roles
              </Text>
            </Pressable>
          </View>
        ) : (
          <Text allowFontScaling style={s.headerTitle}>
            Menciones
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cerrar sugerencias"
          onPress={onClose}
          style={s.closeButton}>
          <Text allowFontScaling style={s.closeText}>
            ×
          </Text>
        </Pressable>
      </View>

      {mention.loading && (
        <Text allowFontScaling accessibilityLiveRegion="polite" style={s.statusText}>
          Cargando opciones…
        </Text>
      )}

      {mention.error && (
        <View style={s.errorContainer}>
          <Text allowFontScaling accessibilityRole="alert" style={s.errorText}>
            {mention.error.message}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reintentar opciones"
            onPress={mention.retry}
            style={s.retryButton}>
            <Text allowFontScaling style={s.retryText}>
              Reintentar
            </Text>
          </Pressable>
        </View>
      )}

      {mention.filterIsPartial && (
        <View style={s.partialNotice}>
          <Text allowFontScaling style={s.partialNoticeText}>
            La búsqueda solo abarca las páginas cargadas.
          </Text>
        </View>
      )}

      {mention.loaded && !mention.loading && items.length === 0 && !mention.error && (
        <Text allowFontScaling style={s.emptyText}>
          No se encontraron opciones.
        </Text>
      )}

      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={s.list}
        contentContainerStyle={s.listContent}>
        {items.map(item => (
          <Pressable
            key={`${item.kind}-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Mencionar ${item.badge} ${item.label}`}
            onPress={() => onSelect(item.target, item.insertLabel)}
            style={({ pressed }) => [s.item, pressed && s.itemPressed]}>
            <View style={s.itemMain}>
              <Text allowFontScaling numberOfLines={1} style={s.itemLabel}>
                @{item.label}
              </Text>
              <View
                style={[
                  s.badge,
                  item.kind === 'role' && s.badgeRole,
                  item.kind === 'everyone' && s.badgeEveryone,
                ]}>
                <Text allowFontScaling style={s.badgeText}>
                  {item.badge}
                </Text>
              </View>
            </View>
            {Boolean(item.secondary) && (
              <Text allowFontScaling numberOfLines={1} style={s.itemSecondary}>
                {item.secondary}
              </Text>
            )}
          </Pressable>
        ))}

        {mention.hasMore && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cargar más resultados de mención"
            disabled={mention.loading}
            onPress={() => void mention.loadMore()}
            style={s.moreButton}>
            <Text allowFontScaling style={s.moreText}>
              {mention.loading ? 'Cargando más…' : 'Cargar más resultados'}
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    maxHeight: 240,
    backgroundColor: '#18192C',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#323558',
    marginBottom: 8,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#282A47',
    backgroundColor: '#151627',
  },
  headerTitle: {
    color: '#9D9DB5',
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 6,
  },
  tabs: {
    flexDirection: 'row',
    gap: 4,
  },
  tab: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    minHeight: 36,
    justifyContent: 'center',
  },
  tabActive: {
    backgroundColor: '#2B2D4F',
  },
  tabText: {
    color: '#9D9DB5',
    fontSize: 12,
    fontWeight: '600',
  },
  tabTextActive: {
    color: '#FFFFFF',
  },
  closeButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    color: '#8C8DA3',
    fontSize: 22,
    lineHeight: 24,
  },
  statusText: {
    color: '#9D9DB5',
    fontSize: 12,
    padding: 10,
  },
  emptyText: {
    color: '#9D9DB5',
    fontSize: 12,
    padding: 10,
  },
  errorContainer: {
    padding: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  errorText: {
    color: '#FF9DA8',
    fontSize: 12,
    flex: 1,
  },
  retryButton: {
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: 'center',
    backgroundColor: '#2B2D4F',
    borderRadius: 6,
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  partialNotice: {
    backgroundColor: '#1C1D33',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#282A47',
  },
  partialNoticeText: {
    color: '#9D9DB5',
    fontSize: 11,
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingVertical: 2,
  },
  item: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#25263F',
  },
  itemPressed: {
    backgroundColor: '#262846',
  },
  itemMain: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  itemLabel: {
    color: '#E5E5F0',
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: '#323558',
  },
  badgeRole: {
    backgroundColor: '#3D306B',
  },
  badgeEveryone: {
    backgroundColor: '#5C4516',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  itemSecondary: {
    color: '#8A8B9F',
    fontSize: 11,
    marginTop: 2,
  },
  moreButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
    borderTopWidth: 1,
    borderTopColor: '#282A47',
  },
  moreText: {
    color: '#B69EFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
