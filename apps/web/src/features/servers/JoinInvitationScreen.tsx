import {
  useActionToasts,
  InvitationJoinError,
  type InvitationRedemption,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';

import './join-invitation.css';

type Props = Readonly<{
  token: string;
  redeem: InvitationRedemption;
  onJoined: (serverId: string) => void;
  onCancel: () => void;
  onLogin: () => void;
}>;

/** The server-created HTTPS link lands on Web; Android opens only after this
 * explicit handoff to the app's existing custom scheme.
 */
export function AndroidInvitationLink({ token }: { token: string }) {
  return (
    <a
      className="invite-android-link"
      href={`discordia://invite#token=${token}`}
    >
      Abrir en Android
    </a>
  );
}

/** Confirmation is explicit because merely opening a shared link must not
 * change membership. Aborting on unmount stops the local result, not necessarily
 * a join already committed by Servers.
 */
export function JoinInvitationScreen({
  token,
  redeem,
  onJoined,
  onCancel,
  onLogin,
}: Props) {
  const publish = useActionToasts()?.publish;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<InvitationJoinError>();
  const pending = useRef(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  async function join() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await redeem(token, controller.signal);
      if (!controller.signal.aborted) {
        publish?.('Te uniste al servidor correctamente.');
        onJoined(result.serverId);
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof InvitationJoinError
            ? reason
            : new InvitationJoinError('uncertain'),
        );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell invite-shell">
      <section className="auth-card invite-card" aria-labelledby="join-title">
        <h1 id="join-title">Unirte a un servidor</h1>
        <p>
          Esta invitación te permite solicitar acceso. Confirmá para entrar.
        </p>
        {error && <p role="alert">{error.message}</p>}
        <div className="invite-actions">
          <button type="button" disabled={busy} onClick={() => void join()}>
            {busy ? 'Uniéndote…' : 'Confirmar ingreso'}
          </button>
          {error?.code === 'session_expired' && (
            <button type="button" onClick={onLogin}>
              Iniciar sesión
            </button>
          )}
          {error?.code === 'uncertain' && (
            <button type="button" onClick={onCancel}>
              Ver Mis servidores
            </button>
          )}
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancelar
          </button>
        </div>
        <AndroidInvitationLink token={token} />
      </section>
    </main>
  );
}
