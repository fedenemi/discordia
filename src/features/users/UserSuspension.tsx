import { useEffect, useRef, useState, type SubmitEvent } from 'react';

import { normalizeUserId, suspendUser, suspensionMessage } from './suspension';
import type { UserSummary } from './directory';

type SuspensionState = {
  step: 'select' | 'confirm' | 'submitting' | 'success';
  userId: string;
  error: string | null;
};

type SuspensionProps = {
  user?: UserSummary;
  onClose?: () => void;
  onSuspended?: () => void;
};

type SuspensionControls = {
  state: SuspensionState;
  onChange: (state: SuspensionState) => void;
  onConfirm: () => void;
  onClose?: () => void;
};

export function UserSuspension({ user, onClose, onSuspended }: SuspensionProps = {}) {
  const { state, setState, confirm } = useSuspension(user, onSuspended);

  return (
    <section className="admin-tools" aria-labelledby="suspension-title">
      <h2 id="suspension-title">Suspend a user</h2>
      {user && (
        <p>
          {user.name} — {user.email}
        </p>
      )}
      <SuspensionStep
        state={state}
        onChange={setState}
        onConfirm={() => void confirm()}
        onClose={onClose}
      />
    </section>
  );
}

function SuspensionStep({ state, onChange, onConfirm, onClose }: SuspensionControls) {
  if (state.step === 'select')
    return (
      <AccountSelection
        userId={state.userId}
        onReview={userId => onChange({ step: 'confirm', userId, error: null })}
      />
    );
  if (state.step === 'success')
    return <SuspensionSuccess state={state} onChange={onChange} onClose={onClose} />;
  return (
    <SuspensionConfirmation
      state={state}
      onChange={onChange}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

function SuspensionConfirmation({
  state,
  onChange,
  onConfirm,
  onClose,
}: SuspensionControls) {
  const busy = state.step === 'submitting';
  return (
    <div className="suspension-step">
      <h3>Confirm account suspension</h3>
      <p>
        User ID: <code>{state.userId}</code>
      </p>
      <p>
        This account will be blocked from signing in and all its sessions will be revoked.
      </p>
      {state.error && (
        <p role="alert" className="error-message">
          {state.error}
        </p>
      )}
      {busy && <p role="status">Suspending account…</p>}
      <div className="suspension-actions">
        <button
          autoFocus
          className="secondary-button"
          disabled={busy}
          onClick={() =>
            onClose ? onClose() : onChange({ ...state, step: 'select', error: null })
          }
        >
          Cancel
        </button>
        <button disabled={busy} onClick={onConfirm}>
          Confirm suspension
        </button>
      </div>
    </div>
  );
}

function AccountSelection({
  userId,
  onReview,
}: {
  userId: string;
  onReview: (userId: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  function review(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get('userId');
    try {
      onReview(normalizeUserId(typeof input === 'string' ? input : ''));
    } catch (error) {
      setError(suspensionMessage(error));
    }
  }
  return (
    <form className="suspension-form" onSubmit={review}>
      <label htmlFor="suspension-user-id">User ID (UUID)</label>
      <input
        autoFocus
        id="suspension-user-id"
        name="userId"
        required
        defaultValue={userId}
        maxLength={64}
        spellCheck={false}
        autoComplete="off"
        aria-describedby="suspension-help"
        aria-invalid={error ? true : undefined}
      />
      <p id="suspension-help">
        Enter the exact account ID. Check it carefully before continuing.
      </p>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      <button type="submit">Review suspension</button>
    </form>
  );
}

/**
 * Keep the reviewed ID fixed until cancel or completion. Aborting on unmount stops
 * client work, not a command Users may have committed. The ref also blocks double
 * submission before disabled controls render. Only a confirmed response refreshes
 * the directory; an uncertain failure keeps the target for deliberate reconfirmation.
 */
function useSuspension(user?: UserSummary, onSuspended?: () => void) {
  const [state, setState] = useState<SuspensionState>({
    step: user ? 'confirm' : 'select',
    userId: user?.id ?? '',
    error: null,
  });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function confirm() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ ...state, step: 'submitting', error: null });
    try {
      await suspendUser(state.userId, controller.signal);
      if (!controller.signal.aborted) {
        setState({ ...state, step: 'success', error: null });
        onSuspended?.();
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setState({ ...state, step: 'confirm', error: suspensionMessage(error) });
    } finally {
      request.current = null;
    }
  }

  return { state, setState, confirm };
}

function SuspensionSuccess({
  state,
  onChange,
  onClose,
}: Omit<SuspensionControls, 'onConfirm'>) {
  return (
    <div className="suspension-step">
      <p role="status">
        Account <code>{state.userId}</code> is suspended. Its sessions have been revoked.
      </p>
      <button
        autoFocus
        onClick={() =>
          onClose ? onClose() : onChange({ step: 'select', userId: '', error: null })
        }
      >
        {onClose ? 'Back to users' : 'Select another account'}
      </button>
    </div>
  );
}
