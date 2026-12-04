import {
  invitationAppLink,
  InvitationJoinError,
  parseInvitationToken,
  useCreateServer,
  useServerDeparture,
  type MembershipAdapter,
  type ServerSummary,
} from '@discordia/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { useServices } from '../../app/SignedIn';
import { Modal } from '../../design/overlays';
import { Button, Field } from '../../design/primitives';
import { AppHandoff } from '../auth/AppHandoff';

type Close = { onClose: () => void };

/** Standard dialog footer: cancel on the left of the confirming action. */
export function DialogActions({
  onClose,
  children,
}: Close & { children: React.ReactNode }) {
  return (
    <div className="ui-modal__actions">
      <Button variant="ghost" onClick={onClose}>
        Cancelar
      </Button>
      {children}
    </div>
  );
}

export function DialogError({ message }: { message?: string }) {
  return message ? (
    <p className="ui-modal__error" role="alert">
      {message}
    </p>
  ) : null;
}

/**
 * Create a server with an optional icon. After an uncertain result (the request
 * may have been applied) the shared hook reuses the same request id on retry,
 * so pressing the button again cannot create a second server.
 */
export function CreateServerDialog({
  onClose,
  onCreated,
}: Close & { onCreated: (server: ServerSummary) => void }) {
  const { servers } = useServices();
  const form = useCreateServer(onCreated, servers);

  function submit(event: FormEvent) {
    event.preventDefault();
    void form.submit();
  }

  function chooseIcon(file: File | undefined) {
    form.setIcon(
      file && {
        kind: 'web',
        data: file,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      },
    );
  }

  return (
    <Modal title="Crear un servidor" onClose={onClose}>
      <form className="ui-form" onSubmit={submit} noValidate>
        <Field
          label="Nombre del servidor"
          value={form.name}
          onChange={(event) => form.setName(event.target.value)}
          error={form.nameError}
          maxLength={100}
          autoFocus
        />
        <Field
          label="Ícono (opcional)"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => chooseIcon(event.target.files?.[0])}
          error={form.iconError}
        />
        <DialogError message={form.error} />
        <DialogActions onClose={onClose}>
          <Button type="submit" busy={form.busy}>
            {form.uncertain ? 'Reintentar' : 'Crear servidor'}
          </Button>
        </DialogActions>
      </form>
    </Modal>
  );
}

/** Accept a full invitation link or the bare 43-character token. */
export function invitationTokenFrom(input: string): string | undefined {
  const value = input.trim();
  if (/^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  return parseInvitationToken(value);
}

type JoinProps = Close & {
  /** A token taken from the address bar; it is redeemed without typing. */
  initialToken?: string;
  onJoined: (serverId: string) => void;
};

/**
 * Join a server from an invitation. The redemption runs once per submit and is
 * cancelled if the dialog closes; an uncertain result tells the user to check
 * the server list instead of retrying blindly.
 */
export function JoinServerDialog({
  onClose,
  initialToken,
  onJoined,
}: JoinProps) {
  const { redeemInvitation } = useServices();
  const [input, setInput] = useState(initialToken ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => attempt.current?.abort(), []);

  async function join(value: string) {
    const token = invitationTokenFrom(value);
    if (!token) {
      setError('Pegá un enlace de invitación válido.');
      return;
    }
    if (busy) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setError('');
    try {
      const { serverId } = await redeemInvitation(token, controller.signal);
      if (!controller.signal.aborted) onJoined(serverId);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(
        failure instanceof InvitationJoinError
          ? failure.message
          : 'No pudimos usar la invitación. Intentá nuevamente.',
      );
      setBusy(false);
    }
  }

  return (
    <Modal title="Unirte a un servidor" onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void join(input);
        }}
      >
        <Field
          label="Enlace de invitación"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          autoFocus
        />
        {initialToken ? (
          <AppHandoff href={invitationAppLink(initialToken)}>
            Abrir la invitación en la app de Android
          </AppHandoff>
        ) : null}
        <DialogError message={error} />
        <DialogActions onClose={onClose}>
          <Button type="submit" busy={busy}>
            Unirme
          </Button>
        </DialogActions>
      </form>
    </Modal>
  );
}

type LeaveProps = Close & {
  server: Pick<ServerSummary, 'id' | 'name'>;
  membership: MembershipAdapter;
  onLeft: () => void;
};

/**
 * Leave a server. The shared hook first reads the current membership (an owner
 * cannot leave) and only then enables the confirmation.
 */
export function LeaveServerDialog({
  onClose,
  server,
  membership,
  onLeft,
}: LeaveProps) {
  const departure = useServerDeparture(server.id, membership, onLeft);
  const { open } = departure;
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    // Ask once per mount. The shared owner cancels its read when the effect is
    // torn down (React StrictMode does that once in development), so a remount
    // asks again; `open` is read through a ref because its identity may change
    // on every render and must not retrigger the request.
    void openRef.current();
  }, []);

  return (
    <Modal title={`Salir de ${server.name}`} onClose={onClose}>
      <p className="ui-modal__hint">
        Vas a dejar de ver sus canales. Para volver vas a necesitar una
        invitación nueva.
      </p>
      <DialogError message={departure.error} />
      <DialogActions onClose={onClose}>
        {departure.uncertain ? (
          // After an unconfirmed write only a read is allowed, never a resend.
          <Button variant="ghost" onClick={() => void departure.check()}>
            Comprobar
          </Button>
        ) : null}
        <Button
          variant="danger"
          busy={departure.busy}
          disabled={!departure.membership || departure.membership.isOwner}
          onClick={() => void departure.confirm()}
        >
          Salir del servidor
        </Button>
      </DialogActions>
    </Modal>
  );
}
