import { ProfileStatusField } from './ProfileStatusField';
import { ActivityPreferenceSelector } from './ActivityPreferenceSelector';
import {
  useActionToasts,
  PROFILE_AVATAR_TYPES,
  PROFILE_DESCRIPTION_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  createProfileUpdate,
  useProfileEditor,
  useOwnProfile,
  type OwnProfile,
  type ProfileReader,
  type ProfileUpdater,
  type ProfileNamesReader,
  type TwoFactorAdapter,
  useOptionalUserBlocks,
} from '@discordia/shared';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from 'react';

import './profile.css';
import { AccountIcon } from '../../components/ui/AccountIcon';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import { BlockedUsersPanel } from '../userBlocks/BlockedUsersPanel';
import { TwoFactorSettings } from './TwoFactorSettings';

type ProfileScreenProps = Readonly<{
  open: boolean;
  initialEditing?: boolean;
  onBack: () => void;
  reader?: ProfileReader;
  updater?: ProfileUpdater;
  profileNamesReader?: ProfileNamesReader;
  sessionKey?: string;
  twoFactorAdapter?: TwoFactorAdapter;
}>;

type ProfileEditor = ReturnType<typeof useProfileEditor>;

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
      aria-label={`Avatar de ${profile.displayName}`}
    >
      <AccountIcon size={48} />
    </span>
  );
}

function ProfileAvatarButton({
  profile,
  onClick,
  disabled,
  describedBy,
  invalid,
}: {
  profile: OwnProfile;
  onClick: () => void;
  disabled?: boolean;
  describedBy?: string;
  invalid?: boolean;
}) {
  return (
    <button
      className="profile-avatar-button"
      type="button"
      aria-label="Cambiar foto de perfil"
      aria-describedby={describedBy}
      aria-invalid={invalid}
      disabled={disabled}
      onClick={onClick}
    >
      <ProfileAvatar profile={profile} />
      <span className="profile-avatar-pencil" aria-hidden="true">
        <svg
          width="28"
          height="28"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m16 4 4 4-11 11-5 1 1-5L16 4Z" />
          <path d="m14 6 4 4" />
        </svg>
      </span>
    </button>
  );
}

/** Preview the current local selection without uploading it before Save.
 * Release each object URL on replacement, cancellation, save, or modal dismissal. */
function useAvatarPreview(avatar: ProfileEditor['values']['avatar']) {
  const image = avatar && 'data' in avatar ? avatar.data : undefined;
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!image) {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return preview;
}

function ProfileAvatarPicker({
  profile,
  editor,
  autoPick,
}: {
  profile: OwnProfile;
  editor: ProfileEditor;
  autoPick: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const picked = useRef(false);
  const preview = useAvatarPreview(editor.values.avatar);
  const error = editor.errors.avatar;
  useLayoutEffect(() => {
    if (!autoPick || picked.current) return;
    picked.current = true;
    input.current?.click();
  }, [autoPick]);
  return (
    <div className="profile-avatar-editor">
      <ProfileAvatarButton
        profile={preview ? { ...profile, avatarUrl: preview } : profile}
        onClick={() => input.current?.click()}
        disabled={editor.busy}
        describedBy={error ? 'profile-avatar-error' : undefined}
        invalid={Boolean(error)}
      />
      <input
        ref={input}
        type="file"
        hidden
        disabled={editor.busy}
        aria-label="Seleccionar foto de perfil"
        accept={PROFILE_AVATAR_TYPES.join(',')}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file)
            editor.setField('avatar', { data: file, fileName: file.name });
          event.currentTarget.value = '';
        }}
      />
    </div>
  );
}

function ProfileIdentity({
  profile,
  children,
}: {
  profile: OwnProfile;
  children: ReactNode;
}) {
  return (
    <section className="profile-identity" aria-label="Identidad">
      {children}
      <h2>{profile.displayName}</h2>
      {profile.customStatus && (
        <p className="profile-custom-status">{profile.customStatus}</p>
      )}
    </section>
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
  editor,
  onCancel,
  avatar,
  hasChanges,
}: {
  editor: ProfileEditor;
  onCancel: () => void;
  avatar: ReactNode;
  hasChanges: boolean;
}) {
  return (
    <form
      className="profile-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!hasChanges || editor.busy) return;
        void editor.submit();
      }}
    >
      <div className="profile-form-avatar">{avatar}</div>
      <ProfileNameField editor={editor} />
      {editor.errors.avatar && (
        <p
          id="profile-avatar-error"
          className="profile-field-error profile-avatar-error"
          role="alert"
        >
          {editor.errors.avatar}
        </p>
      )}
      <ProfileStatusField editor={editor} />
      <ProfileDescriptionField editor={editor} />
      {editor.formError && (
        <p className="profile-form-error" role="alert">
          {editor.formError}
        </p>
      )}
      <ProfileEditActions
        editor={editor}
        onCancel={onCancel}
        hasChanges={hasChanges}
      />
    </form>
  );
}

function ProfileEditingDetails({
  profile,
  reader,
  updater,
  autoPick,
  onCancel,
  onUpdated,
}: {
  profile: OwnProfile;
  reader?: ProfileReader;
  updater: ProfileUpdater;
  autoPick: boolean;
  onCancel: () => void;
  onUpdated: (profile: OwnProfile) => void;
}) {
  const publish = useActionToasts()?.publish;
  const editor = useProfileEditor(profile, updater, (next) => {
    publish?.('Perfil actualizado correctamente.');
    onUpdated(next);
  });
  const hasChanges =
    Object.keys(createProfileUpdate(profile, editor.values)).length > 0;
  return (
    <section
      className="profile-information"
      aria-label="Información del perfil"
    >
      <ProfileEditForm
        editor={editor}
        onCancel={onCancel}
        hasChanges={hasChanges}
        avatar={
          <ProfileAvatarPicker
            profile={profile}
            editor={editor}
            autoPick={autoPick}
          />
        }
      />
      {reader && updater && (
        <ActivityPreferenceSelector reader={reader} updater={updater} />
      )}
    </section>
  );
}

function ProfileDetails({
  profile,
  reader,
  updater,
  initialEditing = false,
  onBack,
}: {
  initialEditing?: boolean;
  profile: OwnProfile;
  reader?: ProfileReader;
  updater?: ProfileUpdater;
  onBack: () => void;
}) {
  const [visibleProfile, setVisibleProfile] = useState(profile);
  const [editing, setEditing] = useState(initialEditing);
  const [pickAvatar, setPickAvatar] = useState(false);
  const previousProfile = useRef(profile);

  useEffect(() => {
    if (previousProfile.current === profile) return;
    previousProfile.current = profile;
    setVisibleProfile(profile);
    setEditing(false);
    setPickAvatar(false);
  }, [profile]);

  if (editing && updater) {
    return (
      <ProfileEditingDetails
        profile={visibleProfile}
        reader={reader}
        updater={updater}
        autoPick={pickAvatar}
        onCancel={onBack}
        onUpdated={onBack}
      />
    );
  }

  return (
    <div className="profile-details">
      <ProfileIdentity profile={visibleProfile}>
        <ProfileAvatarButton
          profile={visibleProfile}
          disabled={!updater}
          onClick={() => {
            setPickAvatar(true);
            setEditing(true);
          }}
        />
      </ProfileIdentity>
      {reader && updater && (
        <ActivityPreferenceSelector reader={reader} updater={updater} />
      )}
      <section
        className="profile-information"
        aria-label="Información del perfil"
      >
        <h2>Acerca de mí</h2>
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
      </section>
    </div>
  );
}

function ProfileContent({
  reader,
  updater,
  initialEditing,
  onBack,
}: Pick<
  ProfileScreenProps,
  'reader' | 'updater' | 'initialEditing' | 'onBack'
>) {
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
  return (
    <ProfileDetails
      profile={state.profile}
      reader={reader}
      updater={updater}
      initialEditing={initialEditing}
      onBack={onBack}
    />
  );
}

function ProfileCloseButton({ close }: { close: () => void }) {
  return (
    <button
      className="profile-close"
      type="button"
      aria-label="Cerrar perfil"
      onClick={close}
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
    </button>
  );
}

function ProfileCard({
  heading,
  ...props
}: ProfileScreenProps & { heading: RefObject<HTMLHeadingElement | null> }) {
  const userBlocks = useOptionalUserBlocks();
  return (
    <section
      className="profile-card"
      aria-labelledby="profile-title"
      inert={!props.open}
    >
      <div className="profile-cover">
        <ProfileCloseButton close={props.onBack} />
        <h1 id="profile-title" ref={heading} tabIndex={-1}>
          Editar perfil
        </h1>
      </div>
      <div className="profile-body">
        <ProfileContent {...props} />
        {props.twoFactorAdapter && (
          <section
            aria-label="Seguridad de la cuenta"
            className="profile-security"
          >
            <TwoFactorSettings
              adapter={props.twoFactorAdapter}
              sessionKey={props.sessionKey}
            />
          </section>
        )}
        {userBlocks && (
          <BlockedUsersPanel namesReader={props.profileNamesReader} />
        )}
      </div>
    </section>
  );
}

export function ProfileScreen(props: ProfileScreenProps) {
  const { dialog, heading, backdropPress, present } = useWorkspaceDialog(
    props.open,
  );
  const dismiss = () => {
    if (props.open) props.onBack();
  };
  return (
    <dialog
      ref={dialog}
      className="profile-dialog workspace-dialog"
      data-state={props.open ? 'open' : 'closed'}
      aria-labelledby="profile-title"
      onCancel={(event) => {
        // File-picker cancellation bubbles too; only the dialog's own cancel
        // request should dismiss the profile and discard its draft.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        dismiss();
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget)
          dismiss();
      }}
    >
      {present && <ProfileCard {...props} onBack={dismiss} heading={heading} />}
    </dialog>
  );
}

function ProfileNameField({ editor }: { editor: ProfileEditor }) {
  return (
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
  );
}

function ProfileDescriptionField({ editor }: { editor: ProfileEditor }) {
  return (
    <div className="profile-field profile-field--description">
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
  );
}

function ProfileEditActions({
  editor,
  onCancel,
  hasChanges,
}: {
  editor: ProfileEditor;
  onCancel: () => void;
  hasChanges: boolean;
}) {
  return (
    <div className="profile-form-actions">
      <button
        className="secondary-button"
        type="button"
        disabled={editor.busy}
        onClick={onCancel}
      >
        Cancelar
      </button>
      <button className="primary-button" disabled={editor.busy || !hasChanges}>
        {editor.busy ? 'Guardando…' : 'Guardar cambios'}
      </button>
    </div>
  );
}
