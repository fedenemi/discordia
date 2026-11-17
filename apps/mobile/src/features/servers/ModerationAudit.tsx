import { useEffect } from 'react';
import {
  formatModerationAuditTime,
  moderationAuditActionLabel,
  type NamedModerationAuditEntry,
  type useModerationAudit,
} from '@discordia/shared';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../components/ui/theme';
import { ServerButton } from './ServerControls';

type State = ReturnType<typeof useModerationAudit>;

export function ModerationAudit({ state }: { state: State }) {
  useAuditAnnouncements(state);
  return (
    <View
      style={styles.workspace}
      accessibilityLabel="Registro de auditoría de moderación">
      <Text accessibilityRole="header" style={styles.title}>
        Registro de auditoría
      </Text>
      <Text style={styles.text}>
        Acciones confirmadas por el servidor, de la más reciente a la más antigua.
      </Text>
      <AuditFeedback state={state} />
      <AuditControls state={state} />
      {state.loaded && state.entries.length === 0 && !state.error && (
        <Text style={styles.text}>No hay acciones de moderación registradas.</Text>
      )}
      {state.entries.map(entry => (
        <AuditRow key={entry.id} entry={entry} />
      ))}
    </View>
  );
}

function useAuditAnnouncements(state: State) {
  useEffect(() => {
    if (state.loading) {
      AccessibilityInfo.announceForAccessibility('Cargando el registro de auditoría.');
      return;
    }
    if (state.error) {
      AccessibilityInfo.announceForAccessibility(state.error.message);
      return;
    }
    if (state.loaded)
      AccessibilityInfo.announceForAccessibility(
        `${state.entries.length} acciones de moderación visibles.`,
      );
  }, [state.loading, state.error, state.loaded, state.entries.length]);
}

function AuditFeedback({ state }: { state: State }) {
  return (
    <View style={styles.group} accessibilityLiveRegion="polite">
      {state.loading && (
        <Text style={styles.text}>
          {state.loaded ? 'Actualizando el registro…' : 'Cargando el registro…'}
        </Text>
      )}
      {state.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {state.error.message}
        </Text>
      )}
      {state.stale && (
        <Text style={styles.text}>
          El registro visible está desactualizado. Actualizalo antes de cargar más.
        </Text>
      )}
      {state.namesError && (
        <Text accessibilityRole="alert" style={styles.error}>
          No pudimos actualizar los nombres. Las identidades siguen visibles por ID.
        </Text>
      )}
    </View>
  );
}

function AuditControls({ state }: { state: State }) {
  return (
    <View style={styles.controls} accessibilityLabel="Controles del registro">
      {(state.error || state.stale) && (
        <ServerButton
          title="Reintentar registro"
          disabled={state.loading}
          onPress={() => void state.refresh()}
        />
      )}
      {state.namesError && (
        <ServerButton
          title="Reintentar nombres"
          disabled={state.loading}
          onPress={() => void state.retryNames()}
        />
      )}
      {state.nextCursor && (
        <ServerButton
          title="Cargar más acciones"
          disabled={state.loading || state.stale}
          onPress={() => void state.loadMore()}
        />
      )}
    </View>
  );
}

function AuditRow({ entry }: { entry: NamedModerationAuditEntry }) {
  return (
    <View
      style={styles.entry}
      accessible
      accessibilityLabel={auditAccessibilityLabel(entry)}>
      <Text accessibilityRole="header" style={styles.entryTitle}>
        {moderationAuditActionLabel(entry.action)}
      </Text>
      <Text style={styles.text}>{formatModerationAuditTime(entry.occurredAt)}</Text>
      <AuditIdentity
        label="Ejecutada por"
        id={entry.actorUserId}
        name={entry.actorName}
      />
      <AuditIdentity label="Sobre" id={entry.targetUserId} name={entry.targetName} />
      {entry.channelId && entry.messageId && (
        <View style={styles.group}>
          <Text selectable style={styles.identity}>
            Canal: {entry.channelId}
          </Text>
          <Text selectable style={styles.identity}>
            Mensaje: {entry.messageId}
          </Text>
        </View>
      )}
    </View>
  );
}

function auditAccessibilityLabel(entry: NamedModerationAuditEntry): string {
  const actor = entry.actorName
    ? `${entry.actorName}, ID ${entry.actorUserId}`
    : entry.actorUserId;
  const target = entry.targetName
    ? `${entry.targetName}, ID ${entry.targetUserId}`
    : entry.targetUserId;
  const context =
    entry.channelId && entry.messageId
      ? ` Canal ${entry.channelId}. Mensaje ${entry.messageId}.`
      : '';
  return `${moderationAuditActionLabel(entry.action)}. ${formatModerationAuditTime(entry.occurredAt)}. Ejecutada por ${actor}. Sobre ${target}.${context}`;
}

function AuditIdentity({
  label,
  id,
  name,
}: {
  label: string;
  id: string;
  name?: string;
}) {
  return (
    <View style={styles.group}>
      <Text style={styles.text}>
        {label}: {name ?? id}
      </Text>
      {name && (
        <Text selectable style={styles.identity}>
          {id}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  workspace: { gap: theme.space.md, minWidth: 0 },
  group: { gap: theme.space.xs, minWidth: 0 },
  controls: { gap: theme.space.sm },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: '700' },
  entryTitle: { color: theme.colors.text, fontSize: 17, fontWeight: '700' },
  text: { color: theme.colors.muted, fontSize: 16, lineHeight: 24 },
  identity: { color: theme.colors.muted, fontSize: 14, lineHeight: 21 },
  error: { color: theme.colors.danger, fontSize: 16, lineHeight: 24 },
  entry: {
    gap: theme.space.sm,
    minWidth: 0,
    padding: theme.space.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surface,
  },
});
