import { useEffect, useRef, useState, type SubmitEvent } from 'react';

import { normalizeUserId, suspendUser, suspensionMessage } from './suspension';

type SuspensionState = {
  step: 'select' | 'confirm' | 'submitting' | 'success';
  userId: string;
  error: string | null;
};

/**
 * Keep the reviewed account fixed until cancel or completion. Aborting on unmount
 * stops client work, not a command Users may already have committed. The ref also
 * prevents duplicate submissions before React has rendered disabled controls.
 */
export function UserSuspension() {
  const [state, setState] = useState<SuspensionState>({
    step: 'select',
    userId: '',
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
      if (!controller.signal.aborted)
        setState({ ...state, step: 'success', error: null });
    } catch (error) {
      if (!controller.signal.aborted)
        setState({ ...state, step: 'confirm', error: suspensionMessage(error) });
    } finally {
      request.current = null;
    }
  }

  return (
    <section className="admin-tools" aria-labelledby="suspension-title">
      <h2 id="suspension-title">Suspend a user</h2>
      <SuspensionStep
        state={state}
        onChange={setState}
        onConfirm={() => void confirm()}
      />
    </section>
  );
}

function SuspensionStep({
  state,
  onChange,
  onConfirm,
}: {
  state: SuspensionState;
  onChange: (state: SuspensionState) => void;
  onConfirm: () => void;
}) {
  if (state.step === 'select')
    return (
      <AccountSelection
        userId={state.userId}
        onReview={userId => onChange({ step: 'confirm', userId, error: null })}
      />
    );
  if (state.step === 'success')
    return (
      <div className="suspension-step">
        <p role="status">
          Account <code>{state.userId}</code> is suspended. Its sessions have been
          revoked.
        </p>
        <button
          autoFocus
          onClick={() => onChange({ step: 'select', userId: '', error: null })}
        >
          Select another account
        </button>
      </div>
    );
  return (
    <SuspensionConfirmation state={state} onChange={onChange} onConfirm={onConfirm} />
  );
}

function SuspensionConfirmation({
  state,
  onChange,
  onConfirm,
}: {
  state: SuspensionState;
  onChange: (state: SuspensionState) => void;
  onConfirm: () => void;
}) {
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
          onClick={() => onChange({ ...state, step: 'select', error: null })}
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
