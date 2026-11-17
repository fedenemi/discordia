import {
  isNotificationHistoryEmpty,
  NOTIFICATION_HISTORY_DAYS,
  type NotificationHistoryItem,
  type NotificationHistoryModel,
} from '@discordia/shared';
import type { ReactNode } from 'react';
import './notification-center.css';

function Feedback({ model }: { model: NotificationHistoryModel }) {
  if (model.loading) return <p role="status">Cargando notificaciones…</p>;
  if (model.error)
    return (
      <div role="alert">
        <p>No pudimos cargar tus notificaciones.</p>
        <button type="button" onClick={model.refresh}>
          Reintentar
        </button>
      </div>
    );
  if (isNotificationHistoryEmpty(model))
    return <p>No tenés notificaciones recientes.</p>;
  return !model.items.length && model.hasMore ? (
    <p>Podés seguir revisando el historial.</p>
  ) : null;
}

function Entry({
  item,
  onOpen,
  origin,
}: {
  item: NotificationHistoryItem;
  origin?: string;
  onOpen: (item: NotificationHistoryItem) => void;
}) {
  const mention = item.kind === 'mention';
  return (
    <li>
      <button
        type="button"
        className="notification-center__row"
        aria-label={mention ? 'Abrir mención' : 'Abrir mensaje directo'}
        aria-describedby={`notification-time-${item.kind}-${item.id}`}
        onClick={() => onOpen(item)}
      >
        <span aria-hidden="true" className="notification-center__icon">
          {mention ? '@' : '↗'}
        </span>
        <span className="notification-center__description">
          <strong>{mention ? 'Mención' : 'Mensaje directo'}</strong>
          <span>{origin ?? 'Consultando origen…'}</span>
        </span>
        <time
          id={`notification-time-${item.kind}-${item.id}`}
          dateTime={item.createdAt}
        >
          {new Date(item.createdAt).toLocaleString('es-AR', {
            dateStyle: 'short',
            timeStyle: 'short',
          })}
        </time>
      </button>
    </li>
  );
}

/** Presentation only; Shared owns source pagination, current-login fences and the empty decision. */
export function NotificationCenter({
  model,
  onOpen,
  settings,
  origins,
  browsingOlder = false,
}: {
  model: NotificationHistoryModel;
  onOpen: (item: NotificationHistoryItem) => void;
  /** Account notification settings rendered above the history. */
  settings?: ReactNode;
  origins?: ReadonlyMap<string, string>;
  /** Older pages are open, so new entries are not being shown as they arrive. */
  browsingOlder?: boolean;
}) {
  return (
    <section
      className="notification-center"
      aria-label="Centro de notificaciones"
    >
      <header>
        <div>
          <h1>Notificaciones</h1>
          <p>Últimos {NOTIFICATION_HISTORY_DAYS} días</p>
        </div>
        {browsingOlder && (
          <button
            type="button"
            onClick={model.refresh}
            disabled={model.loading}
          >
            Ver las más recientes
          </button>
        )}
      </header>
      {settings}
      <Feedback model={model} />
      <ul>
        {model.items.map((item) => (
          <Entry
            key={`${item.kind}:${item.id}`}
            item={item}
            onOpen={onOpen}
            origin={origins?.get(`${item.kind}:${item.id}`)}
          />
        ))}
      </ul>
      {model.hasMore && (
        <button type="button" onClick={model.loadMore} disabled={model.loading}>
          Ver más antiguas
        </button>
      )}
    </section>
  );
}
