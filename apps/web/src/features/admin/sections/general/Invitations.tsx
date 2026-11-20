import {
  invitationExpiryOptions,
  useCreateInvitation,
  useInvitationList,
  useRevokeInvitation,
  type Invitation,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type FormEvent } from 'react';

import { riseIn } from '../../../../design/motion';
import { Button, Field, Skeleton } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import './general.css';

type Create = ReturnType<typeof useCreateInvitation>;
type Revoke = ReturnType<typeof useRevokeInvitation>;

const when = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

/** Human summary of an invitation's remaining validity. */
export function invitationSummary(invitation: Invitation): string {
  const uses =
    invitation.maxUses === null
      ? `${invitation.useCount} usos`
      : `${invitation.useCount} de ${invitation.maxUses} usos`;
  const expiry = invitation.expiresAt
    ? `vence ${when.format(new Date(invitation.expiresAt))}`
    : 'no vence';
  return `${uses} · ${expiry}`;
}

/**
 * The link exists only in this response: Servers never returns it again. It
 * stays on screen until the user says they have copied it.
 */
function CreatedLink({ create }: { create: Create }) {
  const [copied, setCopied] = useState('');
  const link = create.created?.inviteUrl;
  if (!link) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link!);
      setCopied('Enlace copiado.');
    } catch {
      setCopied('No pudimos copiarlo. Seleccionalo y copialo a mano.');
    }
  }
  return (
    <div className="admin-stack" role="status">
      <p className="admin-hint">
        Copiá el enlace ahora: no se vuelve a mostrar.
      </p>
      <div className="invite-link">
        <code>{link}</code>
        <Button variant="ghost" onClick={() => void copy()}>
          Copiar
        </Button>
      </div>
      <span className="general-meta">{copied}</span>
      <Button onClick={create.forgetLink}>Ya lo copié</Button>
    </div>
  );
}

function ExpirySelect({ create }: { create: Create }) {
  return (
    <label className="general-select">
      Vence en
      <select
        value={create.expiry}
        onChange={(event) => create.setExpiry(event.target.value)}
      >
        {invitationExpiryOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function CreateForm({ create }: { create: Create }) {
  const uncertain = create.error?.code === 'creation_uncertain';
  return (
    <form
      className="admin-toolbar"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void create.submit();
      }}
    >
      <ExpirySelect create={create} />
      <Field
        label="Límite de usos (opcional)"
        inputMode="numeric"
        value={create.maxUses}
        onChange={(event) => create.setMaxUses(event.target.value)}
        error={create.usesError ?? create.expiryError}
      />
      <Button
        type="submit"
        busy={create.busy}
        disabled={uncertain && !create.acknowledged}
      >
        Crear invitación
      </Button>
      {create.error ? (
        <p className="admin-error" role="alert">
          {create.error.message}
        </p>
      ) : null}
      {uncertain ? (
        // A lost response may have created a link we cannot recover.
        <label className="settings__switch">
          <input
            type="checkbox"
            checked={create.acknowledged}
            onChange={(event) => create.setAcknowledged(event.target.checked)}
          />
          Entiendo que puede haberse creado una invitación sin enlace visible.
        </label>
      ) : null}
    </form>
  );
}

function Row({
  invitation,
  revoke,
}: {
  invitation: Invitation;
  revoke: Revoke;
}) {
  const selected = revoke.pendingId === invitation.id;
  return (
    <motion.li
      className="admin-row"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      layout
    >
      <span className="admin-row__grow">{invitationSummary(invitation)}</span>
      <span className="general-meta">
        creada {when.format(new Date(invitation.createdAt))}
      </span>
      {selected ? (
        <>
          <Button variant="ghost" onClick={() => revoke.select(undefined)}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            busy={revoke.busy}
            onClick={() => void revoke.confirm()}
          >
            Confirmar
          </Button>
        </>
      ) : (
        <Button variant="ghost" onClick={() => revoke.select(invitation.id)}>
          Revocar
        </Button>
      )}
    </motion.li>
  );
}

type List = ReturnType<typeof useInvitationList>;

/** Failures and confirmations of the list and of a revocation. */
function Feedback({ list, revoke }: { list: List; revoke: Revoke }) {
  return (
    <>
      {list.error ? (
        <p className="admin-error" role="alert">
          {list.error.message}{' '}
          <button type="button" className="auth__link" onClick={list.refresh}>
            Reintentar
          </button>
        </p>
      ) : null}
      {revoke.error ? (
        <p className="admin-error" role="alert">
          {revoke.error.message}
        </p>
      ) : null}
      {revoke.confirmation ? (
        <p className="admin-hint" role="status">
          {revoke.confirmation}
        </p>
      ) : null}
    </>
  );
}

/** Create, list and revoke the server's invitation links. */
export function InvitationsSection({ server, admin }: AdminSectionProps) {
  const list = useInvitationList(server.id, admin.invitations);
  const create = useCreateInvitation(
    server.id,
    admin.invitations,
    list.refresh,
  );
  const revoke = useRevokeInvitation(server.id, admin.invitations, list.remove);
  const active = list.invitations.filter((item) => !item.revokedAt);
  return (
    <div className="admin-stack">
      {create.created ? (
        <CreatedLink create={create} />
      ) : (
        <CreateForm create={create} />
      )}
      <Feedback list={list} revoke={revoke} />
      {!list.loaded && list.loading ? <Skeleton width="60%" /> : null}
      {list.loaded && active.length === 0 ? (
        <p className="admin-hint">No hay invitaciones vigentes.</p>
      ) : null}
      <ul className="admin-list" aria-label="Invitaciones">
        <AnimatePresence initial={false}>
          {active.map((invitation) => (
            <Row key={invitation.id} invitation={invitation} revoke={revoke} />
          ))}
        </AnimatePresence>
      </ul>
      {list.nextCursor ? (
        <Button variant="ghost" busy={list.loading} onClick={list.loadMore}>
          Ver más
        </Button>
      ) : null}
    </div>
  );
}
