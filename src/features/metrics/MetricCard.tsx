import { useEffect, useState } from 'react';
import {
  metricError,
  readMetric,
  type DateRange,
  type Metric,
  type MetricDefinition,
} from './metrics';

type Result =
  | { state: 'loading' }
  | { state: 'ready'; metric: Metric }
  | { state: 'error'; message: string };

function MetricValue({ metric }: { metric: Metric }) {
  return (
    <>
      <p className="metric-value">
        {metric.count === null ? 'Unavailable' : metric.count.toLocaleString()}
      </p>
      {metric.count === null ? (
        <p>No tracking data for this period.</p>
      ) : (
        metric.count === 0 && <p>No activity in this period.</p>
      )}
      {!metric.complete && metric.coverageStartedAt && (
        <p className="metric-coverage">
          {metric.count === null ? 'Tracking began' : 'Partial data · tracking since'}{' '}
          <time dateTime={metric.coverageStartedAt}>{metric.coverageStartedAt}</time>
        </p>
      )}
      <p className="metric-observed">
        Observed <time dateTime={metric.asOf}>{metric.asOf}</time>
      </p>
    </>
  );
}

/** Each owner may fail independently; obsolete responses never enter a new period. */
export function MetricCard({
  definition,
  range,
}: {
  definition: MetricDefinition;
  range: DateRange;
}) {
  const [result, setResult] = useState<Result>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void readMetric(definition, range, controller.signal).then(
      metric => {
        if (current) setResult({ state: 'ready', metric });
      },
      error => {
        if (current) setResult({ state: 'error', message: metricError(error) });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [definition, range, attempt]);
  return (
    <section className="metric-card" aria-label={definition.name}>
      <h2>{definition.name}</h2>
      {result.state === 'loading' && (
        <p role="status">Loading {definition.name.toLowerCase()}…</p>
      )}
      {result.state === 'ready' && <MetricValue metric={result.metric} />}
      {result.state === 'error' && (
        <>
          <p role="alert">{result.message}</p>
          <button
            className="secondary-button"
            onClick={() => {
              setResult({ state: 'loading' });
              setAttempt(value => value + 1);
            }}
          >
            Retry {definition.name.toLowerCase()}
          </button>
        </>
      )}
    </section>
  );
}
