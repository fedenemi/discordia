import {
  getActiveSession,
  getPresencePresentation,
  isMutualServersEmpty,
  usePresence,
  usePublicProfile,
  useUserBlock,
  type PublicProfileData,
  type PublicProfileModel,
} from '@discordia/shared';
import { useEffect, useRef } from 'react';

import { Modal } from '../../design/overlays';
import { Avatar, Button, Skeleton } from '../../design/primitives';
import type { SocialServices } from '../../platform/services';
import { usePeople, usePresenceTone } from './people';

function MutualServers({ model }: { model: PublicProfileModel }) {
  if (isMutualServersEmpty(model)) {
    return <p className="ui-modal__hint">No comparten servidores.</p>;
  }
  return (
    <>
      <ul className="profile__servers">
        {model.servers.map((server) => (
          <li key={server.id}>
            <Avatar name={server.name} src={server.iconUrl} size={24} />
            {server.name}
          </li>
        ))}
      </ul>
      {model.serversError ? (
        <p className="ui-modal__error" role="alert">
          {model.serversError}{' '}
          <button
            type="button"
            className="auth__link"
            onClick={model.retryServers}
          >
            Reintentar
          </button>
        </p>
      ) : null}
      {model.hasMore ? (
        <Button
          variant="ghost"
          busy={model.serversLoading}
          onClick={model.loadMore}
        >
          Ver más servidores
        </Button>
      ) : null}
    </>
  );
}

/**
 * Block or unblock. The shared state distinguishes "unknown" from "not
 * blocked", so the button is disabled until the server has answered and after
 * an uncertain change, when only re-checking is safe.
 */
function ProfileActions({
  userId,
  onMessage,
}: {
  userId: string;
  onMessage: () => void;
}) {
  const block = useUserBlock(userId);
  const { inspect } = block;
  const inspected = useRef<string | undefined>(undefined);
  useEffect(() => {
    // `inspect` changes identity with every state update, so ask once per user.
    if (inspected.current === userId) return;
    inspected.current = userId;
    void inspect();
  }, [inspect, userId]);
  const busy = block.phase === 'loading' || block.phase === 'pending';
  return (
    <>
      {block.error ? (
        <p className="ui-modal__error" role="alert">
          {block.error}
        </p>
      ) : null}
      <div className="ui-modal__actions">
        {block.phase === 'uncertain' ? (
          <Button variant="ghost" onClick={() => void block.inspect()}>
            Comprobar bloqueo
          </Button>
        ) : (
          <Button
            variant={block.blocked ? 'ghost' : 'danger'}
            busy={busy}
            disabled={block.blocked === null}
            onClick={() =>
              void (block.blocked ? block.unblock() : block.block())
            }
          >
            {block.blocked ? 'Desbloquear' : 'Bloquear'}
          </Button>
        )}
        <Button onClick={onMessage}>Enviar mensaje</Button>
      </div>
    </>
  );
}

type ProfileCardProps = {
  userId: string;
  social: SocialServices;
  onClose: () => void;
};

/**
 * Another user's public profile: who they are, their presence, the servers you
 * share, and the two things you can do about them — write or block.
 */
export function ProfileCard({ userId, social, onClose }: ProfileCardProps) {
  const profile = usePublicProfile(social.publicProfiles, userId);
  const data = profile.profile;

  if (profile.status === 'loading' || profile.status === 'closed') {
    return (
      <Modal title="Perfil" onClose={onClose}>
        <div role="status" aria-label="Cargando perfil">
          <Skeleton width="50%" />
        </div>
      </Modal>
    );
  }
  if (!data) {
    return (
      <Modal title="Perfil" onClose={onClose}>
        <p className="ui-modal__error" role="alert">
          {profile.status === 'unavailable'
            ? 'Este perfil ya no está disponible.'
            : 'No pudimos cargar el perfil.'}
        </p>
        <Button variant="ghost" onClick={profile.refresh}>
          Reintentar
        </Button>
      </Modal>
    );
  }
  return (
    <Modal title={data.displayName} onClose={onClose}>
      <ProfileBody data={data} model={profile} onClose={onClose} />
    </Modal>
  );
}

type BodyProps = {
  data: PublicProfileData;
  model: PublicProfileModel;
  onClose: () => void;
};

function ProfileBody({ data, model, onClose }: BodyProps) {
  const { userId } = data;
  const tone = usePresenceTone(userId);
  const status = usePresence([userId]).statuses.get(userId.toLowerCase());
  const { openDirect } = usePeople();
  const own = getActiveSession()?.identity.userId === userId;
  const recipient = {
    userId,
    name: data.displayName,
    avatarUrl: data.avatarUrl,
  };
  return (
    <>
      <div className="profile__head">
        <Avatar
          name={data.displayName}
          src={data.avatarUrl}
          size={64}
          presence={tone}
        />
        <div className="profile__identity">
          <span>{getPresencePresentation(status).label}</span>
          {model.customStatus ? <span>{model.customStatus}</span> : null}
        </div>
      </div>
      {data.description ? (
        <p className="profile__about">{data.description}</p>
      ) : null}
      <h3 className="profile__heading">Servidores en común</h3>
      <MutualServers model={model} />
      {own ? null : (
        <ProfileActions
          userId={userId}
          onMessage={() => (onClose(), openDirect(recipient))}
        />
      )}
    </>
  );
}
