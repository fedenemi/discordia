import {
  ACTIVITY_PREFERENCE_OPTIONS,
  createTwoFactorQrMatrix,
  setAuthenticatedUser,
  useActivityPreference,
  useAuthSession,
  useOwnProfile,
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

function ProfileForm({
  profile,
  social,
  onProfileUpdated,
}: ProfileSectionProps & { profile: OwnProfile }) {
  const { user } = useAuthSession();
  const [current, setCurrent] = useState(profile);
  const [saved, setSaved] = useState(false);
  const form = useProfileEditor(profile, social.updateProfile, (updated) => {
    setCurrent(updated);
    setSaved(true);
    // The dock and message headers read the name from the session store.
    setAuthenticatedUser({
      email: user?.email ?? '',
      displayName: updated.displayName,
    });
    onProfileUpdated?.(updated);
  });
  const avatarData =
    form.values.avatar && 'data' in form.values.avatar
      ? form.values.avatar.data
      : undefined;
  const preview = useBlobPreview(avatarData);
  function submit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    void form.submit();
  }
  return (
    <form className="ui-form" onSubmit={submit} noValidate>
      <div className="profile__head">
        <Avatar
          name={form.values.displayName || current.displayName}
          src={preview ?? current.avatarUrl}
          size={64}
        />
        <Field
          label="Avatar (JPEG, PNG o WebP)"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          error={form.errors.avatar}
          onChange={(event) => {
            setSaved(false);
            const file = event.target.files?.[0];
            form.setField(
              'avatar',
              file && { data: file, fileName: file.name },
            );
          }}
        />
      </div>
      <ProfileFields form={form} onEdit={() => setSaved(false)} />
      {form.formError ? <Notice text={form.formError} /> : null}
      {saved ? (
        <p className="settings__saved" role="status">
          Perfil guardado.
        </p>
      ) : null}
      <Button type="submit" busy={form.busy}>
        Guardar perfil
      </Button>
    </form>
  );
}

function ProfileFields({
  form,
  onEdit,
}: {
  form: ReturnType<typeof useProfileEditor>;
  onEdit: () => void;
}) {
  return (
    <>
      <Field
        label="Nombre"
        value={form.values.displayName}
        onChange={(event) => {
          onEdit();
          form.setField('displayName', event.target.value);
        }}
        error={form.errors.displayName}
      />
      <Field
        label="Estado personalizado"
        value={form.values.customStatus ?? ''}
        onChange={(event) => {
          onEdit();
          form.setField('customStatus', event.target.value);
        }}
        error={form.errors.customStatus}
      />
      <Field
        label="Descripción"
        value={form.values.description}
        onChange={(event) => {
          onEdit();
          form.setField('description', event.target.value);
        }}
        error={form.errors.description}
      />
    </>
  );
}

export function ProfileSection({
  social,
  onProfileUpdated,
}: ProfileSectionProps) {
  const own = useOwnProfile(social.readProfile);
  if (own.state.status === 'loading') return <Skeleton width="60%" />;
  if (own.state.status === 'error') {
    return <Notice text="No pudimos cargar tu perfil." onRetry={own.retry} />;
  }
  return (
    <ProfileForm
      profile={own.state.profile}
      social={social}
      onProfileUpdated={onProfileUpdated}
    />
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
