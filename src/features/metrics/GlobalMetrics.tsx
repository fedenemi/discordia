import { useState, type FormEvent } from 'react';
import { DatadogGraphs } from './DatadogGraphs';
import { MetricCard } from './MetricCard';
import {
  metricDefinitions,
  presetRange,
  rangeError,
  utcToday,
  type DateRange,
} from './metrics';
import './metrics.css';

function PeriodForm({
  range,
  setRange,
  apply,
}: {
  range: DateRange;
  setRange: (range: DateRange) => void;
  apply: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    const problem = rangeError(range);
    setError(problem);
    if (!problem) apply();
  }
  return (
    <form className="metrics-period" onSubmit={submit} aria-label="Metric period">
      <label htmlFor="metric-start">Start date (UTC)</label>
      <input
        id="metric-start"
        type="date"
        required
        min="0001-01-01"
        max={utcToday()}
        value={range.start}
        onChange={event => setRange({ ...range, start: event.target.value })}
      />
      <label htmlFor="metric-end">End date (UTC)</label>
      <input
        id="metric-end"
        type="date"
        required
        min="0001-01-01"
        max={utcToday()}
        value={range.end}
        onChange={event => setRange({ ...range, end: event.target.value })}
      />
      <button type="submit">Apply period</button>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </form>
  );
}

export function GlobalMetrics() {
  const [draft, setDraft] = useState<DateRange>(() => presetRange(7));
  const [applied, setApplied] = useState(() => ({ range: draft, revision: 0 }));
  function apply(range: DateRange) {
    setApplied(previous => ({ range, revision: previous.revision + 1 }));
  }
  function choose(days: number) {
    const range = presetRange(days);
    setDraft(range);
    apply(range);
  }
  return (
    <div className="global-metrics">
      <div className="metric-presets" role="group" aria-label="Quick periods">
        <button className="secondary-button" onClick={() => choose(1)}>
          Today
        </button>
        <button className="secondary-button" onClick={() => choose(7)}>
          Last 7 days
        </button>
        <button className="secondary-button" onClick={() => choose(30)}>
          Last 30 days
        </button>
      </div>
      <PeriodForm range={draft} setRange={setDraft} apply={() => apply(draft)} />
      <p className="metric-period-label">
        {applied.range.start} through {applied.range.end}, inclusive UTC dates · up to 90
        days
      </p>
      <div className="metrics-grid">
        {metricDefinitions.map(definition => (
          <MetricCard
            key={`${definition.id}-${applied.revision}`}
            definition={definition}
            range={applied.range}
          />
        ))}
      </div>
      <p className="description">
        Active users are distinct across the entire period. Sign-ins, authenticated
        requests and new realtime connections count as activity.
      </p>
      <DatadogGraphs />
    </div>
  );
}
