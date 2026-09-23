import { useEffect, useRef, useState } from 'react';
import {
  invitationExpiryOptions,
  useAuthSession,
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
  type CreatedInvitation,
  type Invitation,
  type InvitationsAdapter,
} from '@discordia/shared';
import './invitations.css';

type Props = { serverId: string; adapter: InvitationsAdapter };
type CreateState = ReturnType<typeof useCreateInvitation>;
type RevokeState = ReturnType<typeof useRevokeInvitation>;

/** A new login remounts all secret-bearing state, even for the same user.
 * Token refresh keeps the session ID and therefore preserves the current panel.
 */
export function InvitationsPanel(props: Props) {
  const { session } = useAuthSession();
  const [open, setOpen] = useState(false);
  return (
    <section
      className="invitation-management"
      aria-label="Administración de invitaciones"
    >
      <button
        aria-expanded={open}
        aria-controls="invitation-workspace"
        onClick={() => setOpen(!open)}
      >
        {open ? 'Cerrar invitaciones' : 'Administrar invitaciones'}
      </button>
      {open &&
        (session ? (
          <InvitationWorkspace
            {...props}
            key={`${props.serverId}:${session.identity.userId}:${session.identity.sessionId}`}
          />
        ) : (
          <p role="alert">La sesión terminó. Volvé a iniciar sesión.</p>
        ))}
    </section>
  );
}

function InvitationWorkspace({ serverId, adapter }: Props) {
  const list = useInvitationList(serverId, adapter);
  const form = useCreateInvitation(serverId, adapter, () => {
    list.refresh();
    revoke.select();
  });
  const revoke = useRevokeInvitation(serverId, adapter, (id) => {
    list.remove(id);
    if (form.created?.invitation.id === id) form.forgetLink();
    list.refresh();
  });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const denied =
    list.error?.code === 'unavailable' ||
    list.error?.code === 'session_expired';
  return (
    <div id="invitation-workspace" className="invitation-workspace">
      <h2 ref={heading} tabIndex={-1}>
        Invitaciones del servidor
      </h2>
      <p>
        Compartí un enlace para invitar a tu comunidad. Las invitaciones siguen
        vigentes hasta vencer, agotar sus usos o ser revocadas.
      </p>
      {!denied && <InvitationCreation form={form} revoke={revoke} />}
      <InvitationList
        list={list}
        revoke={revoke}
        createdId={form.created?.invitation.id}
      />
      <p className="servers-hint">
        Podés administrar tus invitaciones; los dueños y administradores también
        pueden administrar las de otros miembros.
      </p>
    </div>
  );
}

function InvitationCreation({
  form,
  revoke,
}: {
  form: CreateState;
  revoke: RevokeState;
}) {
  return (
    <section
      className="invitation-create"
      aria-labelledby="invitation-create-title"
    >
      <h3 id="invitation-create-title">Crear una invitación</h3>
      {form.created ? (
        <CreatedLink
          result={form.created}
          forget={form.forgetLink}
          revoke={revoke}
        />
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <InvitationFields form={form} />
          {form.error && (
            <p className="servers-error" role="alert">
              {form.error.message}
            </p>
          )}
          {form.error?.code === 'creation_uncertain' && (
            <UncertainCreation form={form} />
          )}
          <button
            className="servers-primary"
            disabled={
              form.busy ||
              (form.error?.code === 'creation_uncertain' && !form.acknowledged)
            }
          >
            {form.busy ? 'Creando invitación…' : 'Crear invitación'}
          </button>
        </form>
      )}
    </section>
  );
}

function InvitationFields({ form }: { form: CreateState }) {
  return (
    <div className="invitation-fields">
      <ExpiryField form={form} />
      <UsesField form={form} />
    </div>
  );
}

function ExpiryField({ form }: { form: CreateState }) {
  return (
    <div>
      <label htmlFor="invitation-expiry">La invitación vence después de</label>
      <select
        id="invitation-expiry"
        value={form.expiry}
        disabled={form.busy}
        aria-invalid={Boolean(form.expiryError)}
        aria-describedby="invitation-expiry-error"
        onChange={(event) => form.setExpiry(event.target.value)}
      >
        {invitationExpiryOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {form.expiryError && (
        <p
          id="invitation-expiry-error"
          className="servers-field-error"
          role="alert"
        >
          {form.expiryError}
        </p>
      )}
    </div>
  );
}

function UsesField({ form }: { form: CreateState }) {
  return (
    <div>
      <label htmlFor="invitation-uses">Límite de usos (opcional)</label>
      <input
        id="invitation-uses"
        type="text"
        inputMode="numeric"
        value={form.maxUses}
        disabled={form.busy}
        aria-invalid={Boolean(form.usesError)}
        aria-describedby="invitation-uses-hint invitation-uses-error"
        onChange={(event) => form.setMaxUses(event.target.value)}
      />
      <p id="invitation-uses-hint" className="servers-hint">
        De 1 a 2147483647. Vacío: usos ilimitados.
      </p>
      {form.usesError && (
        <p
          id="invitation-uses-error"
          className="servers-field-error"
          role="alert"
        >
          {form.usesError}
        </p>
      )}
    </div>
  );
}

function UncertainCreation({ form }: { form: CreateState }) {
  return (
    <label className="invitation-acknowledgement">
      <input
        type="checkbox"
        checked={form.acknowledged}
        onChange={(event) => form.setAcknowledged(event.target.checked)}
      />
      Entiendo que un nuevo intento puede crear otra invitación.
    </label>
  );
}

function useInvitationClipboard(inviteUrl: string) {
  const [feedback, setFeedback] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setFeedback(
        'Enlace copiado. Compartilo solo con las personas que quieras invitar.',
      );
    } catch {
      input.current?.focus();
      input.current?.select();
      setFeedback(
        'No pudimos copiar automáticamente. Seleccioná el enlace y copialo manualmente.',
      );
    }
  }
  return { feedback, input, copy };
}

function CreatedLink({
  result,
  forget,
  revoke,
}: {
  result: CreatedInvitation;
  forget: () => void;
  revoke: RevokeState;
}) {
  const { feedback, input, copy } = useInvitationClipboard(result.inviteUrl);
  return (
    <div className="invitation-created">
      <p className="servers-success" role="status">
        Invitación creada.
      </p>
      <label htmlFor="invitation-link">Enlace de invitación</label>
      <input
        ref={input}
        id="invitation-link"
        readOnly
        value={result.inviteUrl}
        aria-describedby="invitation-link-hint"
        onFocus={(event) => event.target.select()}
      />
      <p id="invitation-link-hint">
        Guardá este enlace ahora. Solo se muestra al crearlo; al cerrar,
        recargar o salir de esta pantalla no podremos recuperarlo.
      </p>
      <InvitationMetadata invitation={result.invitation} />
      <div className="invitation-actions">
        <button onClick={() => void copy()}>Copiar enlace</button>
        <button onClick={forget} disabled={revoke.busy}>
          Ya guardé el enlace; crear otra
        </button>
      </div>
      <p role="status">{feedback}</p>
      <RevokeAction invitation={result.invitation} revoke={revoke} />
    </div>
  );
}

function InvitationList({
  list,
  revoke,
  createdId,
}: {
  list: ReturnType<typeof useInvitationList>;
  revoke: RevokeState;
  createdId?: string;
}) {
  return (
    <section
      aria-labelledby="active-invitations-title"
      className="invitation-list"
    >
      <InvitationListHeader list={list} revoke={revoke} />
      <p className="servers-hint">
        Esta lista muestra el estado de la última consulta. Los enlaces
        completos no se vuelven a mostrar.
      </p>
      <InvitationListFeedback list={list} />
      {createdId && (
        <p className="servers-hint">
          La invitación recién creada se muestra arriba, junto a su enlace.
        </p>
      )}
      {revoke.confirmation && (
        <p className="servers-success" role="status">
          {revoke.confirmation}
        </p>
      )}
      <ul>
        {list.invitations
          .filter((row) => row.id !== createdId)
          .map((invitation) => (
            <li key={invitation.id}>
              <h4>Invitación {invitation.id.slice(0, 8)}</h4>
              <InvitationMetadata invitation={invitation} />
              <RevokeAction invitation={invitation} revoke={revoke} />
            </li>
          ))}
      </ul>
      {list.nextCursor && (
        <button onClick={list.loadMore} disabled={list.loading || revoke.busy}>
          Cargar más invitaciones
        </button>
      )}
    </section>
  );
}

/** Own the stable keyboard destination after a revoked row disappears. */
function InvitationListHeader({
  list,
  revoke,
}: {
  list: ReturnType<typeof useInvitationList>;
  revoke: RevokeState;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (revoke.confirmation) heading.current?.focus();
  }, [revoke.confirmation]);
  return (
    <div className="invitation-list-heading">
      <h3 id="active-invitations-title" tabIndex={-1} ref={heading}>
        Invitaciones activas
      </h3>
      <button onClick={list.refresh} disabled={list.loading || revoke.busy}>
        Actualizar lista
      </button>
    </div>
  );
}

function InvitationListFeedback({
  list,
}: {
  list: ReturnType<typeof useInvitationList>;
}) {
  return (
    <>
      {list.loading && <p role="status">Cargando invitaciones…</p>}
      {list.error && (
        <p className="servers-error" role="alert">
          {list.error.message}
        </p>
      )}
      {list.loaded &&
        !list.loading &&
        !list.error &&
        list.invitations.length === 0 && (
          <p>No hay invitaciones activas para administrar.</p>
        )}
    </>
  );
}

function InvitationMetadata({ invitation }: { invitation: Invitation }) {
  const date = (value: string) =>
    new Date(value).toLocaleString('es-AR', { hourCycle: 'h23' });
  return (
    <dl className="invitation-metadata">
      <div>
        <dt>Creada</dt>
        <dd>
          <time dateTime={invitation.createdAt}>
            {date(invitation.createdAt)}
          </time>
        </dd>
      </div>
      <div>
        <dt>Vencimiento</dt>
        <dd>
          {invitation.expiresAt ? (
            <time dateTime={invitation.expiresAt}>
              {date(invitation.expiresAt)}
            </time>
          ) : (
            'Sin vencimiento'
          )}
        </dd>
      </div>
      <div>
        <dt>Usos</dt>
        <dd>
          {invitation.useCount} / {invitation.maxUses ?? 'Sin límite'}
        </dd>
      </div>
    </dl>
  );
}

function RevokeAction({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: RevokeState;
}) {
  const action = useRef<HTMLButtonElement>(null);
  const wasPending = useRef(false);
  const pending = revoke.pendingId === invitation.id;
  useEffect(() => {
    if (wasPending.current && !pending) action.current?.focus();
    wasPending.current = pending;
  }, [pending]);
  if (!pending)
    return (
      <button
        ref={action}
        className="invitation-revoke"
        disabled={revoke.busy}
        onClick={() => revoke.select(invitation.id)}
      >
        Revocar invitación {invitation.id.slice(0, 8)}
      </button>
    );
  return <RevokeConfirmation invitation={invitation} revoke={revoke} />;
}

function RevokeConfirmation({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: RevokeState;
}) {
  return (
    <div
      className="invitation-confirm"
      role="group"
      aria-label={`Revocar invitación ${invitation.id.slice(0, 8)}`}
    >
      <p>
        Este enlace dejará de permitir nuevos ingresos. Los miembros que ya se
        unieron permanecerán en el servidor.
      </p>
      {revoke.error && (
        <p className="servers-error" role="alert">
          {revoke.error.message}
        </p>
      )}
      <div className="invitation-actions">
        <button
          autoFocus
          disabled={revoke.busy}
          onClick={() => revoke.select()}
        >
          Cancelar revocación
        </button>
        <button
          className="invitation-revoke"
          disabled={revoke.busy}
          onClick={() => void revoke.confirm()}
        >
          {revoke.busy ? 'Revocando…' : 'Confirmar revocación'}
        </button>
      </div>
    </div>
  );
}
