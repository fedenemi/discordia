import { useEffect } from 'react';
import {
  formatModerationReportTime,
  moderationReportTargetUserId,
  type NamedModerationReport,
  type useModerationReports,
} from '@discordia/shared';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../components/ui/theme';
import { ServerButton } from './ServerControls';

type State = ReturnType<typeof useModerationReports>;

export function ModerationReports({ state }: { state: State }) {
  useReportAnnouncements(state);
  return (
    <View style={styles.workspace} accessibilityLabel="Bandeja de reportes de moderación">
      <Text accessibilityRole="header" style={styles.title}>
        Reportes pendientes
      </Text>
      <Text style={styles.text}>
        Observaciones confirmadas por Servers, de la más reciente a la más antigua.
      </Text>
      <ReportFeedback state={state} />
      <ReportControls state={state} />
      {state.loaded && state.reports.length === 0 && !state.error && (
        <Text style={styles.text}>No hay reportes pendientes.</Text>
      )}
      {state.reports.map(report => (
        <ReportRow key={report.id} report={report} state={state} />
      ))}
      {Boolean(state.resolution.notice) && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {state.resolution.notice}
        </Text>
      )}
      {state.resolution.selected && <ResolutionConfirmation state={state} />}
    </View>
  );
}

function useReportAnnouncements(state: State) {
  useEffect(() => {
    const message = state.resolution.error?.message ?? state.resolution.notice;
    if (message) {
      AccessibilityInfo.announceForAccessibility(message);
      return;
    }
    if (state.loading) {
      AccessibilityInfo.announceForAccessibility('Cargando reportes de moderación.');
      return;
    }
    if (state.error) AccessibilityInfo.announceForAccessibility(state.error.message);
  }, [state.loading, state.error, state.resolution.error, state.resolution.notice]);
}

function ReportFeedback({ state }: { state: State }) {
  return (
    <View style={styles.group} accessibilityLiveRegion="polite">
      {state.loading && (
        <Text style={styles.text}>
          {state.loaded ? 'Actualizando reportes…' : 'Cargando reportes…'}
        </Text>
      )}
      {state.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {state.error.message}
        </Text>
      )}
      {state.stale && (
        <Text style={styles.text}>
          Los reportes visibles están desactualizados. Actualizalos antes de cargar más.
        </Text>
      )}
      {state.namesError && (
        <Text accessibilityRole="alert" style={styles.error}>
          No pudimos actualizar todos los nombres. Las identidades siguen visibles por ID.
        </Text>
      )}
    </View>
  );
}

function ReportControls({ state }: { state: State }) {
  const locked = Boolean(state.resolution.selected);
  return (
    <View style={styles.controls} accessibilityLabel="Controles de reportes">
      {(state.error || state.stale) && (
        <ServerButton
          title="Reintentar reportes"
          disabled={state.loading || locked}
          onPress={() => void state.refresh()}
        />
      )}
      {state.namesError && (
        <ServerButton
          title="Reintentar nombres"
          disabled={state.loading || locked}
          onPress={() => void state.retryNames()}
        />
      )}
      {state.nextCursor && (
        <ServerButton
          title="Cargar más reportes"
          disabled={state.loading || state.stale || locked}
          onPress={() => void state.loadMore()}
        />
      )}
    </View>
  );
}

function ReportRow({ report, state }: { report: NamedModerationReport; state: State }) {
  const locked = Boolean(state.resolution.selected);
  const targetId = moderationReportTargetUserId(report.target);
  return (
    <View style={styles.entry}>
      <Text accessibilityRole="header" style={styles.entryTitle}>
        {report.target.type === 'message' ? 'Mensaje reportado' : 'Usuario reportado'}
      </Text>
      <Text style={styles.text}>{formatModerationReportTime(report.createdAt)}</Text>
      <Identity
        label="Reportado por"
        id={report.reporterUserId}
        name={report.reporterName}
      />
      <Identity
        label={report.target.type === 'message' ? 'Autor del mensaje' : 'Usuario'}
        id={targetId}
        name={report.targetName}
      />
      <Text style={styles.text}>Motivo: {report.reason}</Text>
      <Text selectable style={styles.identity}>
        Reporte: {report.id}
      </Text>
      {report.target.type === 'message' && (
        <View style={styles.group}>
          <Text selectable style={styles.identity}>
            Canal: {report.target.channelId}
          </Text>
          <Text selectable style={styles.identity}>
            Mensaje: {report.target.messageId}
          </Text>
        </View>
      )}
      <View style={styles.controls}>
        <ServerButton
          title="Marcar como revisado"
          disabled={locked}
          onPress={() => state.resolution.select(report, 'reviewed')}
        />
        <ServerButton
          title="Descartar reporte"
          disabled={locked}
          onPress={() => state.resolution.select(report, 'dismissed')}
        />
      </View>
    </View>
  );
}

function ResolutionConfirmation({ state }: { state: State }) {
  const action = state.resolution.status === 'reviewed' ? 'revisado' : 'descartado';
  return (
    <View style={styles.confirmation} accessibilityLiveRegion="polite">
      <Text accessibilityRole="header" style={styles.entryTitle}>
        ¿Marcar este reporte como {action}?
      </Text>
      <Text style={styles.text}>
        Esto cierra el reporte, pero no elimina mensajes ni modera usuarios
        automáticamente.
      </Text>
      {state.resolution.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {state.resolution.error.message}
        </Text>
      )}
      {state.resolution.uncertain && (
        <Text style={styles.text}>
          No pudimos confirmar el resultado. Reintentá solamente si querés repetir esta
          misma resolución.
        </Text>
      )}
      <View style={styles.controls}>
        <ServerButton
          title="Cerrar"
          disabled={state.resolution.busy}
          onPress={state.resolution.cancel}
        />
        <ServerButton
          title={
            state.resolution.busy
              ? 'Guardando…'
              : state.resolution.uncertain
                ? 'Reintentar la misma resolución'
                : `Confirmar ${action}`
          }
          disabled={state.resolution.busy}
          onPress={() =>
            void (state.resolution.uncertain
              ? state.resolution.retry()
              : state.resolution.submit())
          }
        />
      </View>
    </View>
  );
}

function Identity({ label, id, name }: { label: string; id: string; name?: string }) {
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
  confirmation: {
    gap: theme.space.md,
    padding: theme.space.lg,
    borderWidth: 1,
    borderColor: theme.colors.brand,
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.raised,
  },
});
