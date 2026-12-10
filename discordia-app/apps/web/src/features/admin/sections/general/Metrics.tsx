import {
  metricCoverageText,
  metricEmptyText,
  metricLabels,
  useMetricPeriodForm,
  useServerMetrics,
  type MetricName,
  type ServerIndicator,
  type ServerMetricsDelivery,
} from '@discordia/shared';
import { motion } from 'motion/react';
import { useState } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { Button, Segmented, Skeleton } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import { chartModel } from './models';
import './general.css';

const CHART_WIDTH = 300;
const CHART_HEIGHT = 64;

const PRESETS = [
  { value: '7', label: '7 días' },
  { value: '30', label: '30 días' },
  { value: '90', label: '90 días' },
] as const;

const ORDER: readonly MetricName[] = [
  'total_members',
  'new_members',
  'active_members',
  'messages_sent',
];

/**
 * Hand the CSV to the browser as a download. `beginHandoff` marks the point of
 * no return: after it the export can no longer be cancelled, so it is called
 * immediately before the click that starts the download.
 */
export const downloadCsv: ServerMetricsDelivery = async (file, context) => {
  const url = URL.createObjectURL(
    new Blob([file.contents], { type: file.mimeType }),
  );
  try {
    if (context.signal.aborted || !context.beginHandoff()) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = file.filename;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
};

/** Line chart of a metric's daily values, drawn as the section opens. */
function Chart({ metric, label }: { metric: ServerIndicator; label: string }) {
  const model = chartModel(metric.daily, CHART_WIDTH, CHART_HEIGHT);
  const nonNull = model.points.filter((point) => point.count !== null);
  const showDots = model.points.length <= 31 || nonNull.length === 1;
  return (
    <svg
      className="metric-chart"
      viewBox={`0 -4 ${CHART_WIDTH} ${CHART_HEIGHT + 8}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${label}: máximo diario ${model.max}`}
    >
      <line
        className="metric-chart__base"
        x1="0"
        x2={CHART_WIDTH}
        y1={CHART_HEIGHT}
        y2={CHART_HEIGHT}
      />
      <motion.path
        className="metric-chart__line"
        d={model.path}
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.6, ease: 'easeOut' }}
      />
      {showDots
        ? nonNull.map((point) => (
            <path
              key={point.date}
              className="metric-chart__dot"
              d={`M${point.x} ${point.y}h0`}
            >
              <title>{`${point.date}: ${point.count}`}</title>
            </path>
          ))
        : null}
    </svg>
  );
}

function Card({ name, metric }: { name: MetricName; metric: ServerIndicator }) {
  const label = metricLabels[name];
  return (
    <article className="metric-card">
      <h3>{label}</h3>
      <span className="metric-card__value">{metric.count ?? '—'}</span>
      {metric.count ? (
        <Chart metric={metric} label={label} />
      ) : (
        <p className="admin-hint">{metricEmptyText(metric)}</p>
      )}
      <span className="general-meta">{metricCoverageText(metric)}</span>
    </article>
  );
}

type Metrics = ReturnType<typeof useServerMetrics>;

/** Export asks for confirmation first: the file leaves the app. */
function ExportControls({ metrics }: { metrics: Metrics }) {
  if (!metrics.exportConfirmation) {
    return (
      <Button variant="ghost" onClick={metrics.requestExport}>
        Exportar CSV
      </Button>
    );
  }
  const busy = metrics.exportStatus !== 'idle';
  return (
    <div className="general-notice" role="alert">
      Se va a descargar un archivo con las métricas de este período.
      <Button variant="ghost" onClick={metrics.cancelExport}>
        Cancelar
      </Button>
      <Button busy={busy} onClick={() => void metrics.exportCsv(downloadCsv)}>
        Descargar
      </Button>
    </div>
  );
}

type Preset = (typeof PRESETS)[number]['value'];

function Toolbar({ metrics }: { metrics: Metrics }) {
  const form = useMetricPeriodForm(metrics.apply);
  const [preset, setPreset] = useState<Preset>('7');
  return (
    <div className="admin-toolbar">
      <Segmented
        label="Período"
        value={preset}
        options={PRESETS}
        onChange={(value) => {
          setPreset(value);
          form.preset(Number(value));
        }}
      />
      <ExportControls metrics={metrics} />
    </div>
  );
}

/** Activity indicators for the server over a chosen period. */
export function MetricsSection({ server }: AdminSectionProps) {
  const { servers } = useServices();
  const metrics = useServerMetrics(
    server.id,
    servers.metrics,
    server.canViewMetrics === true,
  );
  const loading = Object.values(metrics.loading).some(Boolean);
  const errors = Object.values(metrics.errors).filter(Boolean);
  const cards = ORDER.filter((name) => metrics.values[name]);

  if (server.canViewMetrics !== true || metrics.denied) {
    return (
      <p className="admin-error" role="alert">
        No tenés permiso para ver las métricas de este servidor.
      </p>
    );
  }
  return (
    <div className="admin-stack">
      <Toolbar metrics={metrics} />
      {[metrics.validation, metrics.exportError, ...new Set(errors)]
        .filter(Boolean)
        .map((text) => (
          <p key={text} className="admin-error" role="alert">
            {text}
          </p>
        ))}
      {loading && cards.length === 0 ? <Skeleton width="60%" /> : null}
      {!loading && cards.length === 0 && errors.length === 0 ? (
        <p className="admin-hint">No hay métricas para este período.</p>
      ) : null}
      <div className="metric-cards">
        {cards.map((name) => (
          <Card key={name} name={name} metric={metrics.values[name]!} />
        ))}
      </div>
    </div>
  );
}
