import {
  metricCoverageText,
  metricEmptyText,
  metricLabels,
  useMetricPeriodForm,
  useServerMetrics,
  type MetricName,
  type ServerIndicator,
} from '@discordia/shared';
import { useState } from 'react';
import { View } from 'react-native';
import Animated, { useReducedMotion, ZoomIn } from 'react-native-reanimated';

import { Button } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { shareCsv } from '../../platform/adminFiles';
import { serversAdapter } from '../../platform/services';
import { Choice, Heading, Hint, Notice, type AdminSectionProps } from './adminKit';
import { chartBars } from './adminModel';

const CHART_HEIGHT = 96;
const PRESETS = [
  { value: '7', label: '7 días' },
  { value: '30', label: '30 días' },
  { value: '90', label: '90 días' },
] as const;
const METRICS: readonly MetricName[] = [
  'total_members',
  'new_members',
  'active_members',
  'messages_sent',
];

/** Daily bars drawn with plain views; an unknown day is left as a gap. */
function Chart({ metric }: { metric: ServerIndicator }) {
  const { colors, radius } = useTheme();
  const reduced = useReducedMotion();
  const bars = chartBars(metric.daily);
  return (
    <View
      accessibilityLabel="Gráfico diario"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-end',
        height: CHART_HEIGHT,
        gap: 1,
      }}>
      {bars.map((bar, index) => (
        <Animated.View
          key={bar.date}
          entering={reduced ? undefined : ZoomIn.delay(Math.min(index, 30) * 8)}
          style={{
            flex: 1,
            height: bar.height === null ? 0 : Math.max(2, bar.height * CHART_HEIGHT),
            borderTopLeftRadius: radius.sm,
            borderTopRightRadius: radius.sm,
            backgroundColor: colors.accentMid,
          }}
        />
      ))}
    </View>
  );
}

function MetricCard({ name, metric }: { name: MetricName; metric: ServerIndicator }) {
  const { colors, radius, spacing, fontSize } = useTheme();
  return (
    <View
      style={{
        gap: spacing.xs,
        padding: spacing.md,
        borderRadius: radius.md,
        backgroundColor: colors.surface1,
      }}>
      <Heading text={metricLabels[name]} />
      <Text
        style={{
          color: colors.textStrong,
          fontSize: fontSize('heading'),
          fontWeight: '800',
        }}>
        {metric.count ?? '—'}
      </Text>
      {metric.count === 0 ? (
        <Hint text={metricEmptyText(metric)} />
      ) : (
        <Chart metric={metric} />
      )}
      <Text style={{ color: colors.textFaint, fontSize: fontSize('caption') }}>
        {metricCoverageText(metric)}
      </Text>
    </View>
  );
}

type Metrics = ReturnType<typeof useServerMetrics>;

/**
 * Export goes through a confirmation because the file leaves the app. The
 * shared owner prepares fresh numbers; `beginHandoff` marks the point after
 * which the export can no longer be cancelled (the share sheet is open).
 */
function Export({ metrics }: { metrics: Metrics }) {
  if (!metrics.exportConfirmation) {
    return (
      <Button variant="ghost" label="Exportar CSV" onPress={metrics.requestExport} />
    );
  }
  const deliver = () =>
    metrics.exportCsv(async (file, { beginHandoff }) => {
      if (beginHandoff()) await shareCsv(file);
    });
  return (
    <>
      <Hint text="El archivo incluye los datos diarios del período elegido." />
      <Button
        label="Compartir archivo"
        busy={metrics.exportStatus !== 'idle'}
        onPress={() => void deliver()}
      />
      <Button variant="ghost" label="Cancelar" onPress={metrics.cancelExport} />
      <Notice text={metrics.exportError} />
    </>
  );
}

/** Activity numbers for a chosen period, with a per-day chart and CSV export. */
export function MetricsSection({ detail }: AdminSectionProps) {
  const metrics = useServerMetrics(
    detail.id,
    serversAdapter.metrics,
    detail.canViewMetrics === true,
  );
  const period = useMetricPeriodForm(metrics.apply);
  const [selectedPreset, setSelectedPreset] = useState('7');
  if (detail.canViewMetrics !== true || metrics.denied) {
    return <Hint text="No tenés permiso para ver las métricas." />;
  }
  const busy = Object.values(metrics.loading).some(Boolean);
  return (
    <>
      <Choice
        label="Período"
        value={selectedPreset}
        options={PRESETS}
        onChange={days => {
          setSelectedPreset(days);
          period.preset(Number(days));
        }}
      />
      <Hint text={`Del ${metrics.period.startDate} al ${metrics.period.endDate} (UTC)`} />
      <Notice text={metrics.validation} />
      <Notice
        text={metrics.errors.servers}
        onRetry={() => void metrics.retry('servers')}
      />
      <Notice
        text={metrics.errors.messages}
        onRetry={() => void metrics.retry('messages')}
      />
      {busy ? <Hint text="Cargando…" /> : null}
      {METRICS.map(name => {
        const metric = metrics.values[name];
        return metric ? <MetricCard key={name} name={name} metric={metric} /> : null;
      })}
      <Export metrics={metrics} />
    </>
  );
}
