import {
  metricLabels,
  metricPreset,
  metricCoverageText,
  metricEmptyText,
  useMetricPeriodForm,
  useServerMetrics,
  type MetricName,
  type ServerIndicator,
  type ServerMetricsAdapter,
} from '@discordia/shared';
import { useNavigationVisibility } from '../../core/useNavigationVisibility';
import './server-metrics.css';
import { MembershipGrowthChart } from './MembershipGrowthChart';

type Model = ReturnType<typeof useServerMetrics>;
type Form = ReturnType<typeof useMetricPeriodForm>;
export function ServerMetricsPanel({
  id,
  adapter,
  active,
}: {
  id: string;
  adapter?: ServerMetricsAdapter;
  active: boolean;
}) {
  const visible = useNavigationVisibility();
  const model = useServerMetrics(id, adapter, active && visible);
  const form = useMetricPeriodForm(model.apply);
  return (
    <div className="server-metrics">
      <p>Fechas UTC · El día de hoy muestra actividad hasta el momento.</p>
      <PeriodControls form={form} />
      {model.validation && <p role="alert">{model.validation}</p>}
      <p>
        Período consultado: {model.period.startDate} — {model.period.endDate}{' '}
        UTC
      </p>
      {model.denied ? (
        <p role="alert">Ya no tenés acceso a las métricas de este servidor.</p>
      ) : (
        <MetricContent model={model} />
      )}
    </div>
  );
}
function PeriodControls({ form }: { form: Form }) {
  return (
    <>
      <div className="metrics-presets">
        {[
          [1, 'Hoy'],
          [7, 'Últimos 7 días'],
          [30, 'Últimos 30 días'],
        ].map(([days, label]) => (
          <button
            type="button"
            key={days}
            onClick={() => form.preset(Number(days))}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        className="metrics-dates"
        onSubmit={(event) => {
          event.preventDefault();
          form.apply();
        }}
      >
        <label>
          Desde (UTC)
          <input
            type="date"
            value={form.draft.startDate}
            max={metricPreset(1).endDate}
            onChange={(e) => form.setStartDate(e.target.value)}
          />
        </label>
        <label>
          Hasta (UTC)
          <input
            type="date"
            value={form.draft.endDate}
            max={metricPreset(1).endDate}
            onChange={(e) => form.setEndDate(e.target.value)}
          />
        </label>
        <button type="submit">Aplicar período</button>
      </form>
    </>
  );
}
function MetricContent({ model }: { model: Model }) {
  return (
    <>
      {(['servers', 'messages'] as const).map((owner) => (
        <div key={owner}>
          {model.loading[owner] && (
            <p role="status">
              Cargando{' '}
              {owner === 'servers' ? 'miembros' : 'actividad y mensajes'}…
            </p>
          )}
          {model.errors[owner] && <p role="alert">{model.errors[owner]}</p>}
          <button
            type="button"
            disabled={model.loading[owner]}
            onClick={() => void model.retry(owner)}
          >
            Actualizar{' '}
            {owner === 'servers' ? 'miembros' : 'actividad y mensajes'}
          </button>
        </div>
      ))}
      <div className="metrics-cards">
        {(Object.keys(metricLabels) as MetricName[]).map((name) => (
          <MetricCard key={name} name={name} metric={model.values[name]} />
        ))}
      </div>
    </>
  );
}
function MetricCard({
  name,
  metric,
}: {
  name: MetricName;
  metric?: ServerIndicator;
}) {
  return (
    <section className="metric-card" aria-label={metricLabels[name]}>
      <h4>{metricLabels[name]}</h4>
      <strong className="metric-total">{metric?.count ?? '—'}</strong>
      {metric ? (
        <>
          <p>{metricCoverageText(metric)}</p>
          {name === 'total_members' ? (
            <>
              <p>
                Cantidad al cierre de cada día UTC; hoy, hasta el momento. El
                total corresponde al último día seleccionado.
              </p>
              {metric.count !== null && (
                <MembershipGrowthChart metric={metric} />
              )}
            </>
          ) : metric.count === 0 ? (
            <p>{metricEmptyText(metric)}</p>
          ) : (
            metric.count !== null && <MetricChart metric={metric} />
          )}
          <DailyValues metric={metric} />
        </>
      ) : (
        <p>
          {name === 'total_members'
            ? 'El gráfico de miembros todavía no está disponible.'
            : 'Esperando datos…'}
        </p>
      )}
    </section>
  );
}
function MetricChart({ metric }: { metric: ServerIndicator }) {
  const maximum = Math.max(1, ...metric.daily.map((day) => day.count ?? 0));
  return (
    <div className="metric-chart" aria-hidden="true">
      {metric.daily.map((day) => (
        <span
          key={day.date}
          title={`${day.date}: ${day.count ?? 'Sin datos'}`}
          className={day.count === null ? 'metric-unknown' : ''}
          style={{
            height:
              day.count === null ? '100%' : `${(100 * day.count) / maximum}%`,
          }}
        />
      ))}
    </div>
  );
}
function DailyValues({ metric }: { metric: ServerIndicator }) {
  return (
    <details>
      <summary>Ver datos por día (UTC)</summary>
      <table>
        <thead>
          <tr>
            <th>Fecha</th>
            <th>Cantidad</th>
            <th>Cobertura</th>
          </tr>
        </thead>
        <tbody>
          {metric.daily.map((day) => (
            <tr key={day.date}>
              <th scope="row">{day.date}</th>
              <td>{day.count ?? 'Sin datos'}</td>
              <td>{day.complete ? 'Completa' : 'Parcial o no disponible'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
