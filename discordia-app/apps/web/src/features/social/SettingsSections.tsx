import {
  ACTIVITY_PREFERENCE_OPTIONS,
  createTwoFactorQrMatrix,
  formatRegistrationDate,
  getOwnActivityLabel,
  setAuthenticatedUser,
  useActionToasts,
  useActivityPreference,
  useAuthSession,
  useOwnProfile,
  usePresence,
  useProfileEditor,
  useTwoFactorManagement,
  useUserBlock,
  useUserBlockList,
  useUserBlockNames,
  type OwnProfile,
  type TotpEnrollment,
} from '@discordia/shared';
import { useEffect, useMemo, useState, type FormEvent } from 'react';

import { useServices } from '../../app/SignedIn';
import { Avatar, Button, Field, Skeleton } from '../../design/primitives';
import type { SocialServices } from '../../platform/services';
import { presenceToneFor } from './people';

type Section = { social: SocialServices };
type ProfileSectionProps = Section & {
  onProfileUpdated?: (profile: OwnProfile) => void;
};

function useBlobPreview(data: unknown): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!(data instanceof Blob) || typeof URL.createObjectURL !== 'function') {
      setUrl(undefined);
      return;
    }
    const created = URL.createObjectURL(data);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [data]);
  return url;
}

function Notice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <p className="ui-modal__error" role="alert">
      {text}{' '}
      {onRetry ? (
        <button type="button" className="auth__link" onClick={onRetry}>
          Reintentar
        </button>
      ) : null}
    </p>
  );
}

type ProfileSummaryProps = { profile: OwnProfile; onEdit: () => void };

/**
 * Read-only view of the own profile: photo, name, the activity status in
 * force, the custom status, the description and the registration date. Editing
 * is a separate, explicit step.
 */
function ProfileSummary({ profile, onEdit }: ProfileSummaryProps) {
  const { session } = useAuthSession();
  const userId = session?.identity.userId;
  const presence = usePresence(userId ? [userId] : []);
  const status = userId
    ? presence.statuses.get(userId.toLowerCase())
    : undefined;
  const since = formatRegistrationDate(profile.registeredAt);
  return (
    <div className="ui-form">
      <div className="profile__head">
        <Avatar
          name={profile.displayName}
          src={profile.avatarUrl}
          size={64}
          presence={presenceToneFor(status)}
        />
        <div className="profile__identity">
          <strong>{profile.displayName}</strong>
          <span>{getOwnActivityLabel(profile.activityPreference, status)}</span>
          {profile.customStatus ? <span>{profile.customStatus}</span> : null}
        </div>
      </div>
      {profile.description ? (
        <p className="profile__about">{profile.description}</p>
      ) : (
        <p className="ui-modal__hint">Todavía no escribiste una descripción.</p>
      )}
      {since ? (
        <p className="ui-modal__hint">Miembro desde el {since}</p>
      ) : null}
      <div className="ui-modal__actions">
        <Button onClick={onEdit}>Editar perfil</Button>
      </div>
    </div>
  );
}

type ProfileFormProps = Section & {
  profile: OwnProfile;
  onSaved: (profile: OwnProfile) => void;
  onCancel: () => void;
};

function ProfileForm({ profile, social, onSaved, onCancel }: ProfileFormProps) {
  const form = useProfileEditor(profile, social.updateProfile, onSaved);
  const avatarData =
    form.values.avatar && 'data' in form.values.avatar
      ? form.values.avatar.data
      : undefined;
  const preview = useBlobPreview(avatarData);
  function submit(event: FormEvent) {
    event.preventDefault();
    void form.submit();
  }
  return (
    <form className="ui-form" onSubmit={submit} noValidate>
      <div className="profile__head">
        <Avatar
          name={form.values.displayName || profile.displayName}
          src={preview ?? profile.avatarUrl}
          size={64}
        />
        <Field
          label="Avatar (JPEG, PNG o WebP)"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          error={form.errors.avatar}
          onChange={(event) => {
            const file = event.target.files?.[0];
            form.setField(
              'avatar',
              file && { data: file, fileName: file.name },
            );
          }}
        />
      </div>
      <ProfileFields form={form} />
      {form.formError ? <Notice text={form.formError} /> : null}
      <div className="ui-modal__actions">
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" busy={form.busy}>
          Guardar perfil
        </Button>
      </div>
    </form>
  );
}

function ProfileFields({
  form,
}: {
  form: ReturnType<typeof useProfileEditor>;
}) {
  return (
    <>
      <Field
        label="Nombre"
        value={form.values.displayName}
        onChange={(event) => form.setField('displayName', event.target.value)}
        error={form.errors.displayName}
      />
      <Field
        label="Estado personalizado"
        value={form.values.customStatus ?? ''}
        onChange={(event) => form.setField('customStatus', event.target.value)}
        error={form.errors.customStatus}
      />
      <Field
        label="Descripción"
        value={form.values.description}
        onChange={(event) => form.setField('description', event.target.value)}
        error={form.errors.description}
      />
    </>
  );
}

/**
 * The profile opens as a read-only summary; "Editar perfil" swaps it for the
 * form. A confirmed save returns to the summary, which already shows the saved
 * values, and announces itself with a toast because the form is gone by then.
 */
export function ProfileSection({
  social,
  onProfileUpdated,
}: ProfileSectionProps) {
  const { user } = useAuthSession();
  const own = useOwnProfile(social.readProfile);
  const publish = useActionToasts()?.publish;
  const [editing, setEditing] = useState(false);
  function saved(updated: OwnProfile) {
    // The dock and message headers read the name from the session store.
    setAuthenticatedUser({
      email: user?.email ?? '',
      displayName: updated.displayName,
    });
    own.accept(updated);
    setEditing(false);
    publish?.('Perfil guardado.', 'success');
    onProfileUpdated?.(updated);
  }
  if (!own.profile) {
    return own.state.status === 'error' ? (
      <Notice text="No pudimos cargar tu perfil." onRetry={own.retry} />
    ) : (
      <Skeleton width="60%" />
    );
  }
  return editing ? (
    <ProfileForm
      profile={own.profile}
      social={social}
      onSaved={saved}
      onCancel={() => setEditing(false)}
    />
  ) : (
    <ProfileSummary profile={own.profile} onEdit={() => setEditing(true)} />
  );
}

/** How the user appears to others: automatic, do not disturb or invisible. */
export function ActivitySection({ social }: Section) {
  const activity = useActivityPreference(
    social.readProfile,
    social.updateProfile,
  );
  if (activity.loading) return <Skeleton width="60%" />;
  return (
    <div className="ui-form" role="radiogroup" aria-label="Estado de actividad">
      {ACTIVITY_PREFERENCE_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={activity.preference === option.value}
          className="settings__option"
          disabled={activity.saving || activity.uncertain}
          onClick={() => void activity.save(option.value)}
        >
          <strong>{option.label}</strong>
          <span>{option.description}</span>
        </button>
      ))}
      {activity.error ? (
        <Notice text={activity.error} onRetry={() => void activity.refresh()} />
      ) : null}
    </div>
  );
}

/** QR code drawn locally from the provisioning URI; it never leaves the page. */
function QrCode({ uri }: { uri: string }) {
  const matrix = useMemo(() => createTwoFactorQrMatrix(uri), [uri]);
  return (
    <svg
      className="settings__qr"
      viewBox={`0 0 ${matrix.size} ${matrix.size}`}
      role="img"
      aria-label="Código QR para tu app de autenticación"
      shapeRendering="crispEdges"
    >
      {matrix.modules.flatMap((row, y) =>
        row.map((on, x) =>
          on ? (
            <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />
          ) : null,
        ),
      )}
    </svg>
  );
}

type TwoFactor = ReturnType<typeof useTwoFactorManagement>;

function Enrollment({
  enrollment,
  flow,
}: {
  enrollment: TotpEnrollment;
  flow: TwoFactor;
}) {
  const [code, setCode] = useState('');
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void flow.confirm(code);
      }}
    >
      <QrCode uri={enrollment.provisioningUri} />
      <p className="ui-modal__hint">
        Escaneá el código o cargá esta clave a mano:{' '}
        <code>{enrollment.manualKey}</code>
      </p>
      <Field
        label="Código de 6 dígitos"
        value={code}
        inputMode="numeric"
        autoComplete="one-time-code"
        onChange={(event) => setCode(event.target.value)}
      />
      <div className="ui-modal__actions">
        <Button variant="ghost" onClick={flow.cancelSetup}>
          Cancelar
        </Button>
        <Button type="submit" busy={flow.busy}>
          Activar
        </Button>
      </div>
    </form>
  );
}

/** Recovery codes are shown once; the user must confirm having saved them. */
function RecoveryCodes({ flow }: { flow: TwoFactor }) {
  return (
    <div className="ui-form">
      <p className="ui-modal__hint">
        Guardá estos códigos de recuperación. No se vuelven a mostrar y cada uno
        sirve una sola vez.
      </p>
      <ul className="settings__codes">
        {flow.recoveryCodes?.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <Button onClick={flow.acknowledgeRecoveryCodes}>Ya los guardé</Button>
    </div>
  );
}

function DisableForm({ flow }: { flow: TwoFactor }) {
  const [password, setPassword] = useState('');
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void flow.disable(password);
      }}
    >
      <p className="ui-modal__hint">
        La verificación en dos pasos está activa.
      </p>
      <Field
        label="Contraseña actual"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      <Button type="submit" variant="danger" busy={flow.busy}>
        Desactivar
      </Button>
    </form>
  );
}

export function SecuritySection({ social }: Section) {
  const { session } = useAuthSession();
  const key =
    session && `${session.identity.userId}:${session.identity.sessionId}`;
  const flow = useTwoFactorManagement(social.twoFactor, key ?? undefined);
  function body() {
    if (flow.recoveryCodes) return <RecoveryCodes flow={flow} />;
    if (flow.enrollment) {
      return <Enrollment enrollment={flow.enrollment} flow={flow} />;
    }
    if (flow.state.status === 'loading') return <Skeleton width="60%" />;
    if (flow.state.status === 'error') {
      return (
        <Notice text={flow.state.message} onRetry={() => void flow.retry()} />
      );
    }
    if (flow.state.value.enabled) return <DisableForm flow={flow} />;
    return (
      <div className="ui-form">
        <p className="ui-modal__hint">
          Sumá un código de tu app de autenticación al iniciar sesión.
        </p>
        <Button busy={flow.busy} onClick={() => void flow.start()}>
          Activar verificación en dos pasos
        </Button>
      </div>
    );
  }
  return (
    <>
      {body()}
      {flow.actionError ? <Notice text={flow.actionError} /> : null}
    </>
  );
}

function BlockedRow({
  userId,
  name,
  avatarUrl,
}: {
  userId: string;
  name: string;
  avatarUrl?: string | null;
}) {
  const block = useUserBlock(userId);
  return (
    <li>
      <Avatar name={name} src={avatarUrl} size={24} />
      <span>{name}</span>
      <Button
        variant="ghost"
        busy={block.phase === 'pending'}
        onClick={() => void block.unblock()}
      >
        Desbloquear
      </Button>
    </li>
  );
}

export function BlockedSection() {
  const { profileNames } = useServices();
  const list = useUserBlockList();
  const names = useUserBlockNames(list.blocks, profileNames);
  if (list.error)
    return <Notice text={list.error} onRetry={() => void list.refresh()} />;
  if (!list.loaded) return <Skeleton width="60%" />;
  if (list.blocks.length === 0) {
    return <p className="ui-modal__hint">No bloqueaste a nadie.</p>;
  }
  return (
    <>
      <ul className="settings__blocked">
        {list.blocks.map((block) => (
          <BlockedRow
            key={block.userId}
            userId={block.userId}
            name={names.names.get(block.userId) ?? block.userId}
            avatarUrl={names.avatars.get(block.userId)}
          />
        ))}
      </ul>
      {list.nextCursor ? (
        <Button
          variant="ghost"
          busy={list.loadingMore}
          onClick={() => void list.loadMore()}
        >
          Ver más
        </Button>
      ) : null}
    </>
  );
}
