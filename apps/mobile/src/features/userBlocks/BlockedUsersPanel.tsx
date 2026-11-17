import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  useUserBlockList,
  useUserBlockNames,
  type ProfileNamesReader,
} from '@discordia/shared';
import { theme } from '../../components/ui/theme';
import { ServerButton } from '../servers/ServerControls';
import { UserBlockSheet, type UserBlockTarget } from './UserBlockSheet';

function blockedDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : new Intl.DateTimeFormat('es-AR', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }).format(date);
}

export function BlockedUsersPanel({ namesReader }: { namesReader?: ProfileNamesReader }) {
  const list = useUserBlockList();
  const profiles = useUserBlockNames(list.blocks, namesReader);
  const [selected, setSelected] = useState<UserBlockTarget | null>(null);
  return (
    <View accessibilityLabel="Usuarios bloqueados" style={styles.section}>
      <View style={styles.heading}>
        <View style={styles.headingCopy}>
          <Text accessibilityRole="header" style={styles.title}>
            Usuarios bloqueados
          </Text>
          <Text style={styles.hint}>
            Administrá quién puede iniciar contacto privado con vos.
          </Text>
        </View>
        {Boolean(list.error) && (
          <ServerButton
            title="Reintentar"
            disabled={list.loading || list.loadingMore}
            onPress={() => void list.refresh()}
          />
        )}
      </View>
      {list.loading && !list.loaded && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          Cargando bloqueos…
        </Text>
      )}
      {Boolean(list.error) && (
        <View style={styles.feedback}>
          <Text accessibilityRole="alert" style={styles.error}>
            {list.error}
          </Text>
          <ServerButton title="Reintentar" onPress={() => void list.refresh()} />
        </View>
      )}
      {Boolean(profiles.error) && (
        <View style={styles.feedback}>
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            {profiles.error} Los identificadores siguen disponibles.
          </Text>
          <ServerButton title="Reintentar nombres" onPress={profiles.retry} />
        </View>
      )}
      {list.loaded && !list.error && list.blocks.length === 0 && (
        <Text style={styles.hint}>No bloqueaste a ningún usuario.</Text>
      )}
      {list.blocks.map(block => {
        const name = profiles.names.get(block.userId) ?? 'Usuario';
        return (
          <View key={block.userId} style={styles.row}>
            <View style={styles.identity}>
              <Text style={styles.name}>{name}</Text>
              <Text style={styles.meta}>Bloqueado el {blockedDate(block.blockedAt)}</Text>
              <Text selectable style={styles.id}>
                {block.userId}
              </Text>
            </View>
            <ServerButton
              title="Desbloquear"
              onPress={() => setSelected({ userId: block.userId, name })}
            />
          </View>
        );
      })}
      {list.nextCursor && (
        <ServerButton
          title={list.loadingMore ? 'Cargando…' : 'Cargar más'}
          disabled={list.loadingMore}
          onPress={() => void list.loadMore()}
        />
      )}
      {selected && (
        <UserBlockSheet
          target={selected}
          close={() => setSelected(null)}
          changed={() => setSelected(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 12,
    paddingTop: 16,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  heading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  headingCopy: { flex: 1, minWidth: 190, gap: 4 },
  title: { color: theme.colors.text, fontSize: 16, fontWeight: '700' },
  hint: { color: theme.colors.muted, fontSize: 14, lineHeight: 21 },
  feedback: { gap: 8 },
  error: { color: theme.colors.danger, fontSize: 14, lineHeight: 21 },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
    backgroundColor: theme.colors.raised,
  },
  identity: { flex: 1, minWidth: 190, gap: 3 },
  name: { color: theme.colors.text, fontSize: 15, fontWeight: '700' },
  meta: { color: theme.colors.muted, fontSize: 13 },
  id: { color: theme.colors.muted, fontSize: 12 },
});
