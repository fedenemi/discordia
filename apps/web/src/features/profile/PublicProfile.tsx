import {
  getPresencePresentation,
  isMutualServersEmpty,
  type PresenceStatus,
  type PublicProfileModel,
} from '@discordia/shared';
import { MessageAvatar } from '../messages/MessageAvatar';
import './public-profile.css';

type Props = {
  model: PublicProfileModel;
  onClose(): void;
  presenceStatus?: PresenceStatus | null;
};
export function PublicProfile({ model, onClose, presenceStatus }: Props) {
  return (
    <section className="public-profile">
      <header>
        <span>Perfil público</span>
        <button type="button" aria-label="Cerrar perfil" onClick={onClose}>
          Cerrar
        </button>
      </header>
      {model.status === 'ready' && model.profile ? (
        <>
          <PublicIdentity model={model} presenceStatus={presenceStatus} />
          <CommonServers model={model} />
        </>
      ) : (
        <ProfileNotice model={model} />
      )}
    </section>
  );
}
function PublicIdentity({
  model,
  presenceStatus,
}: Pick<Props, 'model' | 'presenceStatus'>) {
  const profile = model.profile!;
  const presence = getPresencePresentation(presenceStatus);
  return (
    <div className="public-profile-identity">
      <MessageAvatar src={profile.avatarUrl} />
      <h2>{profile.displayName}</h2>
      <p
        className="public-profile-presence"
        aria-label={`Estado: ${presence.ariaLabel}`}
      >
        {presence.symbol} <span>{presence.label}</span>
      </p>
      <h3>Descripción</h3>
      <p className="public-profile-bio">
        {profile.description || 'Sin descripción.'}
      </p>
    </div>
  );
}
function CommonServers({ model }: Pick<Props, 'model'>) {
  return (
    <section
      className="public-profile-servers"
      aria-label="Servidores en común"
    >
      <h3>Servidores en común</h3>
      {model.serversLoading && <p role="status">Cargando servidores…</p>}
      {model.serversError && (
        <div role="alert">
          <p>No pudimos consultar los servidores en común.</p>
          <button type="button" onClick={model.retryServers}>
            Reintentar servidores
          </button>
        </div>
      )}
      {isMutualServersEmpty(model) && <p>No comparten servidores.</p>}
      <ul>
        {model.servers.map((server) => (
          <li key={server.id}>
            <MessageAvatar src={server.iconUrl} />
            <span>{server.name}</span>
          </li>
        ))}
      </ul>
      {model.hasMore && (
        <button
          type="button"
          disabled={model.serversLoading}
          onClick={model.loadMore}
        >
          Ver más servidores
        </button>
      )}
    </section>
  );
}
function ProfileNotice({ model }: Pick<Props, 'model'>) {
  if (model.status === 'unavailable')
    return <p role="status">Perfil no disponible.</p>;
  if (model.status === 'error')
    return (
      <div role="alert">
        <p>No pudimos cargar el perfil.</p>
        <button type="button" onClick={model.refresh}>
          Reintentar
        </button>
      </div>
    );
  return <p role="status">Cargando perfil…</p>;
}
