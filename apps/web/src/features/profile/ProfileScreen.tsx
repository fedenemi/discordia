import { useEffect, useRef, useState } from 'react';
import {
  PROFILE_AVATAR_TYPES,
  PROFILE_DESCRIPTION_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  useProfileEditor,
  useOwnProfile,
  type OwnProfile,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import './profile.css';

type ProfileScreenProps = Readonly<{
  onBack: () => void;
  onLogout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  reader?: ProfileReader;
  updater?: ProfileUpdater;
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

function ProfileEditForm({
  profile,
  updater,
  onCancel,
  onUpdated,
}: {
  profile: OwnProfile;
  updater: ProfileUpdater;
  onCancel: () => void;
  onUpdated: (profile: OwnProfile) => void;
}) {
  const editor = useProfileEditor(profile, updater, onUpdated);
  return (
    <form
      className="profile-form"
      onSubmit={(event) => {
        event.preventDefault();
        void editor.submit();
      }}
    >
      <div className="profile-field">
        <label htmlFor="profile-name">Nombre</label>
        <input
          id="profile-name"
          value={editor.values.displayName}
          maxLength={PROFILE_NAME_MAX_LENGTH + 1}
          aria-invalid={Boolean(editor.errors.displayName)}
          aria-describedby={
            editor.errors.displayName ? 'profile-name-error' : undefined
          }
          onChange={(event) =>
            editor.setField('displayName', event.currentTarget.value)
          }
        />
        {editor.errors.displayName && (
          <p className="profile-field-error" id="profile-name-error">
            {editor.errors.displayName}
          </p>
        )}
      </div>
      <div className="profile-field">
        <label htmlFor="profile-description">Descripción</label>
        <textarea
          id="profile-description"
          value={editor.values.description}
          maxLength={PROFILE_DESCRIPTION_MAX_LENGTH + 1}
          aria-invalid={Boolean(editor.errors.description)}
          aria-describedby={`profile-description-help${
            editor.errors.description ? ' profile-description-error' : ''
          }`}
          onChange={(event) =>
            editor.setField('description', event.currentTarget.value)
          }
        />
        <p id="profile-description-help" className="profile-field-help">
          {editor.values.description.length}/{PROFILE_DESCRIPTION_MAX_LENGTH}
        </p>
        {editor.errors.description && (
          <p className="profile-field-error" id="profile-description-error">
            {editor.errors.description}
          </p>
        )}
      </div>
      <div className="profile-field">
        <label htmlFor="profile-avatar">Foto de perfil</label>
        <input
          id="profile-avatar"
          type="file"
          accept={PROFILE_AVATAR_TYPES.join(',')}
          aria-invalid={Boolean(editor.errors.avatar)}
          aria-describedby={`profile-avatar-help${
            editor.errors.avatar ? ' profile-avatar-error' : ''
          }`}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            editor.setField(
              'avatar',
              file ? { data: file, fileName: file.name } : undefined,
            );
          }}
        />
        <p id="profile-avatar-help" className="profile-field-help">
          JPG, PNG o WebP de hasta 5 MB.
        </p>
        {editor.errors.avatar && (
          <p className="profile-field-error" id="profile-avatar-error">
            {editor.errors.avatar}
          </p>
        )}
      </div>
      {editor.formError && (
        <p className="profile-form-error" role="alert">
          {editor.formError}
        </p>
      )}
      <div className="profile-form-actions">
        <button
          className="secondary-button"
          type="button"
          disabled={editor.busy}
          onClick={onCancel}
        >
          Cancelar
        </button>
        <button className="primary-button" disabled={editor.busy}>
          {editor.busy ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </div>
    </form>
  );
}

function ProfileDetails({
  profile,
  updater,
}: {
  profile: OwnProfile;
  updater?: ProfileUpdater;
}) {
  const [visibleProfile, setVisibleProfile] = useState(profile);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const previousProfile = useRef(profile);

  useEffect(() => {
    if (previousProfile.current === profile) return;
    previousProfile.current = profile;
    setVisibleProfile(profile);
    setEditing(false);
    setNotice('');
  }, [profile]);

  function updated(next: OwnProfile) {
    setVisibleProfile(next);
    setEditing(false);
    setNotice('Perfil actualizado correctamente.');
  }

  return (
    <div className="profile-details">
      <section className="profile-identity" aria-label="Identidad">
        <ProfileAvatar profile={visibleProfile} />
        <h2>{visibleProfile.displayName}</h2>
        <p className="profile-caption">Tu espacio en Discordia</p>
      </section>
      <section
        className="profile-information"
        aria-label="Información del perfil"
      >
        <h2>Acerca de mí</h2>
        {editing && updater ? (
          <ProfileEditForm
            profile={visibleProfile}
            updater={updater}
            onCancel={() => setEditing(false)}
            onUpdated={updated}
          />
        ) : (
          <>
            <p className="profile-description">
              {visibleProfile.description?.trim() ||
                'Todavía no agregaste una descripción.'}
            </p>
            <dl>
              <div>
                <dt>Miembro desde</dt>
                <dd>{registrationDate(visibleProfile.registeredAt)}</dd>
              </div>
            </dl>
            <div className="profile-edit">
              <button
                className="primary-button"
                disabled={!updater}
                aria-describedby={!updater ? 'profile-edit-note' : undefined}
                onClick={() => {
                  setNotice('');
                  setEditing(true);
                }}
              >
                Editar perfil
              </button>
              {!updater && (
                <p id="profile-edit-note">
                  La edición no está disponible en este entorno.
                </p>
              )}
            </div>
            {notice && (
              <p className="profile-success" role="status">
                {notice}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function ProfileContent({
  reader,
  updater,
}: Pick<ProfileScreenProps, 'reader' | 'updater'>) {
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
  return <ProfileDetails profile={state.profile} updater={updater} />;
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
            Esta vista muestra los datos guardados en tu perfil de Discordia.
          </p>
          <ProfileContent reader={props.reader} updater={props.updater} />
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
