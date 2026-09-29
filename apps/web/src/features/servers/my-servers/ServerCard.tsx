// apps/web/src/features/servers/my-servers/ServerCard.tsx

import {
  ServerDetail,
  serverInitials,
  ServerUnreadSnapshot,
} from '@discordia/shared';

export default function ServerCard({
  server,
  open,
  unread,
}: Readonly<{
  server: ServerDetail | { id: string; name: string };
  open: (id: string) => void;
  unread?: ServerUnreadSnapshot;
}>) {
  const description =
    'description' in server && typeof server.description === 'string'
      ? server.description
      : 'Tu espacio de texto y voz';

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open(server.id);
    }
  };

  return (
    <article
      className="server-card"
      role="button"
      tabIndex={0}
      onClick={() => open(server.id)}
      onKeyDown={handleKeyDown}
      aria-label={`Abrir ${server.name}`}
    >
      <div className="server-cover" aria-hidden="true">
        <span>{serverInitials(server.name)}</span>
      </div>

      <div className="server-card-body">
        <h2>{server.name}</h2>

        {unread?.hasUnread && (
          <span className="server-unread-badge">Actividad sin leer</span>
        )}

        <p>{description}</p>
      </div>
    </article>
  );
}
