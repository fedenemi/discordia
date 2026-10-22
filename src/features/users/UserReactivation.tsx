import { useEffect, useRef, useState } from 'react';

import type { UserSummary } from './directory';
import { reactivateUser, reactivationMessage } from './reactivation';

type ReactivationProps = {
  user: UserSummary;
  onClose: () => void;
  onReactivated: () => void;
};

export function UserReactivation({ user, onClose, onReactivated }: ReactivationProps) {
  const { state, confirm } = useReactivation(user.id, onReactivated);
  const busy = state.step === 'submitting';
  return (
    <section className="admin-tools" aria-labelledby="reactivation-title">
      <h2 id="reactivation-title">Reactivate a user</h2>
      <p>
        {user.name} — {user.email}
      </p>
      <p>
        User ID: <code>{user.id}</code>
      </p>
      {state.step === 'success' ? (
        <>
          <p role="status">
            Account <code>{user.id}</code> is active. A new sign-in is required; previous
            sessions remain invalid.
          </p>
          <button autoFocus onClick={onClose}>
            Back to users
          </button>
        </>
      ) : (
        <ReactivationConfirmation
          busy={busy}
          error={state.error}
          onClose={onClose}
          onConfirm={() => void confirm()}
        />
      )}
    </section>
  );
}

function ReactivationConfirmation({
  busy,
  error,
  onClose,
  onConfirm,
}: {
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="suspension-step">
      <h3>Confirm account reactivation</h3>
      <p>
        This account will be able to sign in again. Previous sessions stay invalid; the
        user must sign in again.
      </p>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      {busy && <p role="status">Reactivating account…</p>}
      <div className="suspension-actions">
        <button autoFocus className="secondary-button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button disabled={busy} onClick={onConfirm}>
          Confirm reactivation
        </button>
      </div>
    </div>
  );
}

/**
 * The directory holds the reviewed account fixed until dismissal. Block duplicate
 * submissions synchronously and ignore responses after unmount. Aborting stops
 * client work, not a server commit. Only confirmed success reloads the directory;
 * its independent read failure must never become a failed reactivation.
 */
function useReactivation(userId: string, onReactivated: () => void) {
  const [state, setState] = useState({
    step: 'confirm' as 'confirm' | 'submitting' | 'success',
    error: null as string | null,
  });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function confirm() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ step: 'submitting', error: null });
    try {
      await reactivateUser(userId, controller.signal);
      if (!controller.signal.aborted) {
        setState({ step: 'success', error: null });
        onReactivated();
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setState({ step: 'confirm', error: reactivationMessage(error) });
    } finally {
      request.current = null;
    }
  }

  return { state, confirm };
}
