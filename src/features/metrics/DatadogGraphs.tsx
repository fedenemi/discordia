import { useEffect, useState } from 'react';
import { datadogDashboardLink, readEmbed, type Embed } from './metrics';

type Result =
  { state: 'loading' } | { state: 'ready'; embed: Embed } | { state: 'error' };

/**
 * Offer staff two independent ways to see the daily graphs.
 *
 * The embed holds one-use URLs only in mounted memory and discards them before
 * every reload. The optional "Open in Datadog" link does not depend on that grant,
 * so it stays visible when the embed is loading, unavailable or rejected by Datadog.
 */
export function DatadogGraphs() {
  const dashboardLink = datadogDashboardLink();
  const [result, setResult] = useState<Result>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void readEmbed(controller.signal).then(
      embed => {
        if (current) setResult({ state: 'ready', embed });
      },
      () => {
        if (current) setResult({ state: 'error' });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [attempt]);
  return (
    <section className="datadog-graphs" aria-label="Daily usage graphs">
      <h2>Daily usage in Datadog</h2>
      <p>
        Graph dates are controlled inside Datadog. Daily active users count each person
        once per day.
      </p>
      {dashboardLink && (
        <p className="datadog-link">
          <a
            className="secondary-button"
            href={dashboardLink}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in Datadog
          </a>
          <span>Requires a Datadog account in the Discordia organization.</span>
        </p>
      )}
      {result.state === 'loading' && <p role="status">Loading graphs…</p>}
      {result.state === 'error' && (
        <p role="alert">Datadog graphs are temporarily unavailable.</p>
      )}
      {result.state === 'ready' &&
        (result.embed.enabled ? (
          <iframe
            title="Datadog daily platform usage"
            src={result.embed.url}
            referrerPolicy="no-referrer"
          />
        ) : (
          <p>Datadog graphs are not configured.</p>
        ))}
      <button
        className="secondary-button"
        onClick={() => {
          setResult({ state: 'loading' });
          setAttempt(value => value + 1);
        }}
      >
        Reload graphs
      </button>
    </section>
  );
}
