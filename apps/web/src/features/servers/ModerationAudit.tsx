import {
  formatModerationAuditTime,
  moderationAuditActionLabel,
  type NamedModerationAuditEntry,
  type useModerationAudit,
} from '@discordia/shared';

type State = ReturnType<typeof useModerationAudit>;

export function ModerationAudit({ state }: { state: State }) {
  return (
    <section
      className="moderation-audit"
      aria-labelledby="moderation-audit-heading"
      aria-busy={state.loading}
    >
      <header>
        <div>
          <h2 id="moderation-audit-heading">Registro de auditoría</h2>
          <p>
            Acciones confirmadas por el servidor, de la más reciente a la más
            antigua.
          </p>
        </div>
      </header>
      <AuditFeedback state={state} />
      <AuditControls state={state} />
      {state.loaded && state.entries.length === 0 && !state.error && (
        <p>No hay acciones de moderación registradas.</p>
      )}
      {state.entries.length > 0 && (
        <ol className="moderation-audit-list">
          {state.entries.map((entry) => (
            <AuditRow key={entry.id} entry={entry} />
          ))}
        </ol>
      )}
    </section>
  );
}

function AuditFeedback({ state }: { state: State }) {
  return (
    <>
      {state.loading && (
        <p role="status">
          {state.loaded ? 'Actualizando el registro…' : 'Cargando el registro…'}
        </p>
      )}
      {state.error && <p role="alert">{state.error.message}</p>}
      {state.stale && (
        <p role="status">
          El registro visible está desactualizado. Actualizalo antes de cargar
          más.
        </p>
      )}
      {state.namesError && (
        <p role="alert">
          No pudimos actualizar los nombres. Las identidades siguen visibles por
          ID.
        </p>
      )}
    </>
  );
}

function AuditControls({ state }: { state: State }) {
  return (
    <div
      className="moderation-audit-controls"
      aria-label="Controles del registro"
    >
      {(state.error || state.stale) && (
        <button
          type="button"
          disabled={state.loading}
          onClick={() => void state.refresh()}
        >
          Reintentar registro
        </button>
      )}
      {state.namesError && (
        <button
          type="button"
          disabled={state.loading}
          onClick={() => void state.retryNames()}
        >
          Reintentar nombres
        </button>
      )}
      {state.nextCursor && (
        <button
          type="button"
          disabled={state.loading || state.stale}
          onClick={() => void state.loadMore()}
        >
          Cargar más acciones
        </button>
      )}
    </div>
  );
}

function AuditRow({ entry }: { entry: NamedModerationAuditEntry }) {
  return (
    <li>
      <h3>{moderationAuditActionLabel(entry.action)}</h3>
      <time dateTime={entry.occurredAt}>
        {formatModerationAuditTime(entry.occurredAt)}
      </time>
      <AuditIdentity
        label="Ejecutada por"
        id={entry.actorUserId}
        name={entry.actorName}
      />
      <AuditIdentity
        label="Sobre"
        id={entry.targetUserId}
        name={entry.targetName}
      />
      {entry.channelId && entry.messageId && (
        <dl className="moderation-audit-context">
          <div>
            <dt>Canal</dt>
            <dd>{entry.channelId}</dd>
          </div>
          <div>
            <dt>Mensaje</dt>
            <dd>{entry.messageId}</dd>
          </div>
        </dl>
      )}
    </li>
  );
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
    <p className="moderation-audit-identity">
      <span>{label}: </span>
      <strong>{name ?? id}</strong>
      {name && <small>{id}</small>}
    </p>
  );
}
