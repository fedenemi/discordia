// apps/web/src/features/servers/my-servers/ServerList.tsx

import './my-servers.css';
import {
  ServersAdapter,
  UnreadAdapter,
  useServerList,
  useServerUnreadSnapshots,
} from '@discordia/shared';
import ServerCard from './ServerCard';
import {
  ReadFeedback,
  UnreadFeedback,
} from '../../notifications-inbox/UnreadFeedback';
import { Plus } from 'lucide-react';

type AdapterProps = { adapter: ServersAdapter };

export function ServerList({
  adapter,
  create,
  open,
  unreadAdapter,
}: AdapterProps & {
  create: () => void;
  open: (id: string) => void;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerList(adapter);
  const unread = useServerUnreadSnapshots(
    state.data.map((server) => server.id),
    unreadAdapter,
  );
  return (
    <>
      <header className="servers-heading">
        <div>
          <p className="servers-eyebrow">TU COMUNIDAD</p>
          <h1>Mis servidores</h1>
          <p>Un lugar para encontrarte con tu gente.</p>
        </div>
        <button className="servers-primary" onClick={create}>
          <Plus /> Crear servidor
        </button>
      </header>
      <ReadFeedback {...state} />
      <UnreadFeedback
        {...unread}
        active={Boolean(unreadAdapter && state.data.length)}
      />
      {state.data?.length === 0 && !state.loading && (
        <section className="servers-empty">
          <span className="servers-empty-icon" aria-hidden="true">
            ▦
          </span>
          <h2>Tu comunidad empieza acá</h2>
          <p>
            Todavía no tenés servidores. Creá el primero y dale un lugar a tus
            conversaciones.
          </p>
          <button className="servers-primary" onClick={create}>
            Crear mi primer servidor
          </button>
        </section>
      )}
      <div className="servers-grid">
        {state.data?.map((server) => (
          <ServerCard
            key={server.id}
            server={server}
            open={open}
            unread={unread.snapshots[server.id]}
          />
        ))}
      </div>
      {state.nextCursor && !state.loading && (
        <button
          className="servers-primary"
          disabled={state.loadingMore}
          onClick={() => void state.loadMore()}
        >
          {state.loadingMore ? 'Cargando…' : 'Cargar más servidores'}
        </button>
      )}
    </>
  );
}
