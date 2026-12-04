import { useEffect, useRef, useState } from 'react';

import type { UserSummary } from './directory';
import { reactivateUser, reactivationMessage } from './suspension';

type ReactivationState = {
  step: 'confirm' | 'submitting' | 'success';
  error: string | null;
};

type ReactivationProps = {
  user: UserSummary;
  onClose: () => void;
  onReactivated: () => void;
};

/**
 * Confirm reactivation of one suspended account chosen in the directory or a
 * dossier. The row is a fixed review snapshot, never authorization: Users rechecks
 * the current staff identity for the command. Unlike suspension there is no UUID
 * entry step, because only an account already shown as suspended can be selected.
 */
export function UserReactivation({ user, onClose, onReactivated }: ReactivationProps) {
  const { state, confirm } = useReactivation(user.id, onReactivated);
  return (
    <section className="admin-tools" aria-labelledby="reactivation-title">
      <h2 id="reactivation-title">Reactivate a user</h2>
      <p>
        {user.name} — {user.email}
      </p>
      {state.step === 'success' ? (
        <div className="suspension-step">
          <p role="status">
            Account <code>{user.id}</code> is active. The user must sign in again.
          </p>
          <button autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      ) : (
        <ReactivationConfirmation
          userId={user.id}
          state={state}
          onConfirm={() => void confirm()}
          onClose={onClose}
        />
      )}
    </section>
  );
}

function ReactivationConfirmation({
  userId,
  state,
  onConfirm,
  onClose,
}: {
  userId: string;
  state: ReactivationState;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const busy = state.step === 'submitting';
  return (
    <div className="suspension-step">
      <h3>Confirm account reactivation</h3>
      <p>
        User ID: <code>{userId}</code>
      </p>
      <p>
        This account will be able to sign in again. Sessions revoked by the suspension
        stay invalid.
      </p>
      {state.error && (
        <p role="alert" className="error-message">
          {state.error}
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
 * Aborting on unmount stops client work, not a command Users may have committed.
 * The ref also blocks double submission before disabled controls render. Only a
 * confirmed response reports success and refreshes the caller; an uncertain
 * failure keeps the reviewed account for deliberate reconfirmation.
 */
function useReactivation(userId: string, onReactivated: () => void) {
  const [state, setState] = useState<ReactivationState>({ step: 'confirm', error: null });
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
