// apps/web/src/features/notifications-inbox/UnreadFeedback.tsx

export function ReadFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  return (
    <>
      {loading && (
        <p role="status" className="servers-feedback">
          Cargando servidores y canales…
        </p>
      )}
      {error && (
        <div className="servers-error" role="alert">
          <p>{error}</p>
          <button onClick={retry}>Reintentar</button>
        </div>
      )}
    </>
  );
}

export function UnreadFeedback({
  loading,
  error,
  retry,
  active,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  active: boolean;
}) {
  if (!active) return null;
  return (
    <div className={`unread-feedback${error ? ' unread-feedback-error' : ''}`}>
      {loading && <span role="status">Actualizando actividad sin leer…</span>}
      {error && <span role="alert">{error}</span>}
      <button onClick={retry} disabled={loading}>
        {error ? 'Reintentar indicadores' : 'Actualizar indicadores'}
      </button>
    </div>
  );
}
