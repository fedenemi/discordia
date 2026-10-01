// apps/web/src/features/notifications-inbox/NotificationsScreen.tsx
import './notifications.css';

export function NotificationsScreen() {
  return (
    <section className="notifications-empty">
      <span className="notifications-empty-icon" aria-hidden="true">
        🔔
      </span>
      <h2>Notificaciones</h2>
      <p>
        Acá vas a poder ver, en un solo lugar, la actividad sin leer de todos
        tus servidores.
      </p>
    </section>
  );
}
