import {
  formatModerationReportTime,
  moderationReportTargetUserId,
  type NamedModerationReport,
  type useModerationReports,
} from '@discordia/shared';
import { useEffect, useRef } from 'react';

type State = ReturnType<typeof useModerationReports>;

export function ModerationReports({ state }: { state: State }) {
  return (
    <section
      className="moderation-reports"
      aria-labelledby="moderation-reports-heading"
      aria-busy={state.loading}
    >
      <header>
        <div>
          <h2 id="moderation-reports-heading">Reportes pendientes</h2>
          <p>
            Observaciones confirmadas por Servers, de la más reciente a la más
            antigua.
          </p>
        </div>
      </header>
      <ReportFeedback state={state} />
      <ReportControls state={state} />
      {state.loaded && state.reports.length === 0 && !state.error && (
        <p>No hay reportes pendientes.</p>
      )}
      {state.reports.length > 0 && (
        <ol className="moderation-report-list">
          {state.reports.map((report) => (
            <ReportRow key={report.id} report={report} state={state} />
          ))}
        </ol>
      )}
      {state.resolution.notice && (
        <p role="status">{state.resolution.notice}</p>
      )}
      {state.resolution.selected && <ResolutionConfirmation state={state} />}
    </section>
  );
}

function ReportFeedback({ state }: { state: State }) {
  return (
    <>
      {state.loading && (
        <p role="status">
          {state.loaded ? 'Actualizando reportes…' : 'Cargando reportes…'}
        </p>
      )}
      {state.error && <p role="alert">{state.error.message}</p>}
      {state.stale && (
        <p role="status">
          Los reportes visibles están desactualizados. Actualizalos antes de
          cargar más.
        </p>
      )}
      {state.namesError && (
        <p role="alert">
          No pudimos actualizar todos los nombres. Las identidades siguen
          visibles por ID.
        </p>
      )}
    </>
  );
}

function ReportControls({ state }: { state: State }) {
  const locked = Boolean(state.resolution.selected);
  return (
    <div
      className="moderation-report-controls"
      aria-label="Controles de reportes"
    >
      {(state.error || state.stale) && (
        <button
          type="button"
          data-report-refresh
          disabled={state.loading || locked}
          onClick={() => void state.refresh()}
        >
          Reintentar reportes
        </button>
      )}
      {state.namesError && (
        <button
          type="button"
          disabled={state.loading || locked}
          onClick={() => void state.retryNames()}
        >
          Reintentar nombres
        </button>
      )}
      {state.nextCursor && (
        <button
          type="button"
          disabled={state.loading || state.stale || locked}
          onClick={() => void state.loadMore()}
        >
          Cargar más reportes
        </button>
      )}
    </div>
  );
}

function ReportRow({
  report,
  state,
}: {
  report: NamedModerationReport;
  state: State;
}) {
  const locked = Boolean(state.resolution.selected);
  return (
    <li data-report-id={report.id}>
      <div>
        <h3>
          {report.target.type === 'message'
            ? 'Mensaje reportado'
            : 'Usuario reportado'}
        </h3>
        <time dateTime={report.createdAt}>
          {formatModerationReportTime(report.createdAt)}
        </time>
      </div>
      <Identity
        label="Reportado por"
        id={report.reporterUserId}
        name={report.reporterName}
      />
      <Identity
        label={
          report.target.type === 'message' ? 'Autor del mensaje' : 'Usuario'
        }
        id={moderationReportTargetUserId(report.target)}
        name={report.targetName}
      />
      <p className="moderation-report-reason">Motivo: {report.reason}</p>
      <dl className="moderation-metadata">
        <div>
          <dt>ID del reporte</dt>
          <dd>{report.id}</dd>
        </div>
        {report.target.type === 'message' && (
          <>
            <div>
              <dt>Canal</dt>
              <dd>{report.target.channelId}</dd>
            </div>
            <div>
              <dt>Mensaje</dt>
              <dd>{report.target.messageId}</dd>
            </div>
          </>
        )}
      </dl>
      <div className="moderation-actions">
        <button
          type="button"
          disabled={locked}
          onClick={() => state.resolution.select(report, 'reviewed')}
        >
          Marcar como revisado
        </button>
        <button
          type="button"
          disabled={locked}
          onClick={() => state.resolution.select(report, 'dismissed')}
        >
          Descartar reporte
        </button>
      </div>
    </li>
  );
}

function ResolutionConfirmation({ state }: { state: State }) {
  const selected = state.resolution.selected!;
  const action =
    state.resolution.status === 'reviewed' ? 'revisado' : 'descartado';
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    confirmation.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      const row = document.querySelector<HTMLElement>(
        `[data-report-id="${selected.id}"]`,
      );
      (
        row?.querySelector<HTMLButtonElement>('button:not(:disabled)') ??
        document.querySelector<HTMLButtonElement>('[data-report-refresh]')
      )?.focus();
    };
  }, [selected.id]);
  return (
    <div
      ref={confirmation}
      className="moderation-confirmation"
      role="region"
      aria-labelledby="report-resolution-title"
      aria-busy={state.resolution.busy}
    >
      <h2 id="report-resolution-title">¿Marcar este reporte como {action}?</h2>
      <p>
        Esto cierra el reporte, pero no elimina mensajes ni modera usuarios
        automáticamente.
      </p>
      {state.resolution.error && (
        <p role="alert">{state.resolution.error.message}</p>
      )}
      {state.resolution.uncertain && (
        <p role="status">
          No pudimos confirmar el resultado. Reintentá solamente si querés
          repetir esta misma resolución.
        </p>
      )}
      <div className="moderation-actions">
        <button
          type="button"
          disabled={state.resolution.busy}
          onClick={state.resolution.cancel}
        >
          Cerrar
        </button>
        <button
          type="button"
          className="servers-primary"
          disabled={state.resolution.busy}
          onClick={() =>
            void (state.resolution.uncertain
              ? state.resolution.retry()
              : state.resolution.submit())
          }
        >
          {state.resolution.busy
            ? 'Guardando…'
            : state.resolution.uncertain
              ? 'Reintentar la misma resolución'
              : `Confirmar ${action}`}
        </button>
      </div>
    </div>
  );
}

function Identity({
  label,
  id,
  name,
}: {
  label: string;
  id: string;
  name?: string;
}) {
  return (
    <p className="moderation-report-identity">
      <span>{label}: </span>
      <strong>{name ?? id}</strong>
      {name && <small>{id}</small>}
    </p>
  );
}
