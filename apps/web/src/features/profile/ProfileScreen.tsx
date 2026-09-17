import { useEffect, useRef, useState } from 'react';
import {
  useOwnProfile,
  type OwnProfile,
  type ProfileReader,
} from '@discordia/shared';
import './profile.css';

type ProfileScreenProps = Readonly<{
  onBack: () => void;
  onLogout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  reader?: ProfileReader;
}>;

function ProfileAvatar({ profile }: { profile: OwnProfile }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  if (profile.avatarUrl && failedUrl !== profile.avatarUrl) {
    return (
      <img
        className="profile-avatar"
        src={profile.avatarUrl}
        alt={`Foto de ${profile.displayName}`}
        onError={() => setFailedUrl(profile.avatarUrl!)}
      />
    );
  }
  return (
    <span
      className="profile-avatar profile-avatar--fallback"
      role="img"
      aria-label={`Avatar de ejemplo de ${profile.displayName}`}
    >
      {profile.displayName.trim().slice(0, 2).toLocaleUpperCase('es-AR') || '?'}
    </span>
  );
}

function registrationDate(value: string | null): string {
  if (!value) return 'Fecha no disponible';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : new Intl.DateTimeFormat('es-AR', {
        dateStyle: 'long',
        timeZone: 'UTC',
      }).format(date);
}

function ProfileDetails({ profile }: { profile: OwnProfile }) {
  return (
    <div className="profile-details">
      <section className="profile-identity" aria-label="Identidad">
        <ProfileAvatar profile={profile} />
        <h2>{profile.displayName}</h2>
        <p className="profile-caption">Tu espacio en Discordia</p>
      </section>
      <section
        className="profile-information"
        aria-label="Información del perfil"
      >
        <h2>Acerca de mí</h2>
        <p className="profile-description">
          {profile.description?.trim() ||
            'Todavía no agregaste una descripción.'}
        </p>
        <dl>
          <div>
            <dt>Miembro desde</dt>
            <dd>{registrationDate(profile.registeredAt)}</dd>
          </div>
        </dl>
        <div className="profile-edit">
          <button
            className="primary-button"
            disabled
            aria-describedby="profile-edit-note"
          >
            Editar perfil
          </button>
          <p id="profile-edit-note">
            La edición de perfil estará disponible próximamente.
          </p>
        </div>
      </section>
    </div>
  );
}

function ProfileContent({ reader }: Pick<ProfileScreenProps, 'reader'>) {
  const { state, retry } = useOwnProfile(reader);
  if (state.status === 'loading') {
    return (
      <p className="profile-feedback" role="status">
        Cargando tu perfil…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="profile-feedback">
        <p role="alert">No pudimos cargar tu perfil. Intentá nuevamente.</p>
        <button className="secondary-button" onClick={retry}>
          Reintentar
        </button>
      </div>
    );
  }
  return <ProfileDetails profile={state.profile} />;
}

function ProfileFooter({
  onLogout,
  logoutBusy,
  logoutError,
}: Pick<ProfileScreenProps, 'onLogout' | 'logoutBusy' | 'logoutError'>) {
  return (
    <footer className="profile-footer">
      <p role="alert">{logoutError}</p>
      <button
        className="secondary-button"
        disabled={logoutBusy}
        onClick={onLogout}
      >
        {logoutBusy ? 'Cerrando…' : 'Cerrar sesión'}
      </button>
    </footer>
  );
}

export function ProfileScreen(props: ProfileScreenProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <main className="profile-screen">
      <header className="profile-header">
        <button className="secondary-button" onClick={props.onBack}>
          ← Volver al inicio
        </button>
        <span className="profile-wordmark">
          Discordia<span aria-hidden="true"> / </span>Perfil
        </span>
      </header>
      <section className="profile-card" aria-labelledby="profile-title">
        <div className="profile-cover">
          <p className="eyebrow">Tu cuenta</p>
          <h1 id="profile-title" ref={heading} tabIndex={-1}>
            Mi perfil
          </h1>
        </div>
        <div className="profile-body">
          <p className="profile-demo">
            Vista de demostración: el nombre corresponde a tu sesión; el avatar,
            la descripción y la fecha son de ejemplo.
          </p>
          <ProfileContent reader={props.reader} />
          <ProfileFooter
            onLogout={props.onLogout}
            logoutBusy={props.logoutBusy}
            logoutError={props.logoutError}
          />
        </div>
      </section>
    </main>
  );
}
