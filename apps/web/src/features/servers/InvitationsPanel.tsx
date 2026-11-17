import {
  useActionToastResult,
  invitationExpiryOptions,
  useAuthSession,
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
  type CreatedInvitation,
  type Invitation,
  type InvitationsAdapter,
} from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  AdministrationItem,
  matchesAdministrationSearch,
} from './AdministrationItem';
import './invitations.css';

type Props = {
  serverId: string;
  adapter: InvitationsAdapter;
  inline?: boolean;
};
type CreateState = ReturnType<typeof useCreateInvitation>;
type RevokeState = ReturnType<typeof useRevokeInvitation>;

/** A new login remounts all secret-bearing state, even for the same user.
 * Token refresh keeps the session ID and therefore preserves the current panel.
 * Inline administration opens immediately and keeps this owner mounted when its
 * section is hidden, preserving drafts, one-time links and uncertain revocations.
 */
export function InvitationsPanel(props: Props) {
  const { session } = useAuthSession();
  const [open, setOpen] = useState(false);
  return (
    <section
      className={`invitation-management${props.inline ? ' invitation-management--inline' : ''}`}
      aria-label="Administración de invitaciones"
    >
      {!props.inline && (
        <button
          aria-expanded={open}
          aria-controls="invitation-workspace"
          onClick={() => setOpen(!open)}
        >
          {open ? 'Cerrar invitaciones' : 'Administrar invitaciones'}
        </button>
      )}
      {(props.inline || open) &&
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

function InvitationWorkspace({ serverId, adapter, inline }: Props) {
  const list = useInvitationList(serverId, adapter);
  const form = useCreateInvitation(serverId, adapter, () => {
    list.refresh();
    revoke.select();
  });
  useActionToastResult(form.created, 'Invitación creada correctamente.');
  const revoke = useRevokeInvitation(serverId, adapter, (id) => {
    list.remove(id);
    if (form.created?.invitation.id === id) form.forgetLink();
    list.refresh();
  });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!inline) heading.current?.focus();
  }, [inline]);
  const denied =
    list.error?.code === 'unavailable' ||
    list.error?.code === 'session_expired';
  return (
    <div
      id="invitation-workspace"
      className="invitation-workspace administration-directory"
    >
      <h2
        ref={heading}
        tabIndex={-1}
        className={inline ? 'visually-hidden' : undefined}
      >
        Invitaciones del servidor
      </h2>
      <InvitationList
        list={list}
        revoke={revoke}
        createdId={form.created?.invitation.id}
        creation={!denied && <InvitationCreation form={form} revoke={revoke} />}
        uncertain={form.error?.code === 'creation_uncertain'}
      />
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
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLElement>(null);
  const visible = editing || Boolean(form.created);
  const dismiss = () => {
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <>
      {!visible && (
        <button
          ref={trigger}
          type="button"
          className="administration-add"
          aria-label="Crear invitación"
          aria-expanded={false}
          aria-controls="invitation-create-editor"
          disabled={revoke.busy || Boolean(revoke.pendingId)}
          onClick={() => {
            setEditing(true);
            requestAnimationFrame(() =>
              editor.current
                ?.querySelector<HTMLElement>('select, input')
                ?.focus(),
            );
          }}
        >
          <span aria-hidden="true">+</span>
        </button>
      )}
      <section
        ref={editor}
        id="invitation-create-editor"
        className="invitation-create"
        aria-labelledby="invitation-create-title"
        hidden={!visible}
      >
        <h3 id="invitation-create-title">
          {form.created ? 'Invitación creada' : 'Nueva invitación'}
        </h3>
        {form.created ? (
          <CreatedLink
            result={form.created}
            forget={() => {
              form.forgetLink();
              dismiss();
            }}
            revoke={revoke}
          />
        ) : (
          <InvitationCreateForm form={form} revoke={revoke} dismiss={dismiss} />
        )}
      </section>
    </>
  );
}

function InvitationCreateForm({
  form,
  revoke,
  dismiss,
}: {
  form: CreateState;
  revoke: RevokeState;
  dismiss: () => void;
}) {
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!revoke.busy && !revoke.pendingId) void form.submit();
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
      <div className="invitation-actions">
        <button
          type="button"
          disabled={form.busy || revoke.busy || Boolean(revoke.pendingId)}
          onClick={dismiss}
        >
          Cancelar
        </button>
        <button
          className="servers-primary"
          disabled={
            form.busy ||
            revoke.busy ||
            Boolean(revoke.pendingId) ||
            (form.error?.code === 'creation_uncertain' && !form.acknowledged)
          }
        >
          {form.busy ? 'Creando…' : 'Crear invitación'}
        </button>
      </div>
    </form>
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
      <label htmlFor="invitation-expiry">Vencimiento</label>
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
      <label htmlFor="invitation-uses">Límite de usos</label>
      <input
        id="invitation-uses"
        type="text"
        inputMode="numeric"
        placeholder="Sin límite"
        value={form.maxUses}
        disabled={form.busy}
        aria-invalid={Boolean(form.usesError)}
        aria-describedby="invitation-uses-error"
        onChange={(event) => form.setMaxUses(event.target.value)}
      />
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
        Guardá el enlace: solo se muestra una vez y no se recupera al recargar.
      </p>
      <InvitationMetadata invitation={result.invitation} />
      <div className="invitation-actions">
        <button onClick={() => void copy()}>Copiar enlace</button>
        <button onClick={forget} disabled={revoke.busy}>
          Ya guardé el enlace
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
  creation,
  uncertain,
}: {
  list: ReturnType<typeof useInvitationList>;
  revoke: RevokeState;
  createdId?: string;
  creation: ReactNode;
  uncertain: boolean;
}) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (revoke.confirmation) search.current?.focus();
  }, [revoke.confirmation]);
  const matches = list.invitations.filter(
    (row) =>
      row.id !== createdId &&
      matchesAdministrationSearch(query, `Invitación ${row.id}`),
  );
  return (
    <section
      aria-label="Invitaciones activas"
      className="invitation-list administration-directory"
    >
      <input
        ref={search}
        className="administration-search"
        type="search"
        placeholder="Buscar invitación"
        aria-label="Buscar invitación por identificador"
        value={query}
        disabled={Boolean(revoke.pendingId) || revoke.busy}
        onChange={(event) => setQuery(event.target.value)}
      />
      <InvitationListFeedback list={list} />
      {(list.error || uncertain || revoke.error) && (
        <button onClick={list.refresh} disabled={list.loading || revoke.busy}>
          Reintentar lista
        </button>
      )}
      {query.trim() && !matches.length && !list.loading && (
        <p role="status">Sin coincidencias en las invitaciones cargadas.</p>
      )}
      {revoke.confirmation && (
        <ActionToast message={revoke.confirmation} tone="success" />
      )}
      <ul className="administration-list">
        {matches.map((invitation) => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            revoke={revoke}
          />
        ))}
      </ul>
      {creation}
      {list.nextCursor && (
        <button onClick={list.loadMore} disabled={list.loading || revoke.busy}>
          Cargar más invitaciones
        </button>
      )}
    </section>
  );
}

function InvitationRow({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: RevokeState;
}) {
  return (
    <AdministrationItem
      name={`Invitación ${invitation.id.slice(0, 8)}`}
      icon={<span aria-hidden="true">↗</span>}
      badge={`${invitation.useCount} / ${invitation.maxUses ?? '∞'} usos`}
      locked={revoke.busy || Boolean(revoke.pendingId)}
      forceOpen={revoke.pendingId === invitation.id}
    >
      <InvitationMetadata invitation={invitation} />
      <div className="invitation-actions">
        <RevokeAction invitation={invitation} revoke={revoke} />
      </div>
    </AdministrationItem>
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
        aria-label={`Revocar invitación ${invitation.id.slice(0, 8)}`}
        disabled={revoke.busy || Boolean(revoke.pendingId)}
        onClick={() => revoke.select(invitation.id)}
      >
        Revocar invitación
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
