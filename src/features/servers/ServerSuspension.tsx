import { useEffect, useRef, useState, type SubmitEvent } from 'react';

import { type ServerSummary } from './servers';
import { setServerSuspension, serverSuspensionMessage } from './suspension';

type Props = {
  server: ServerSummary;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onCancel: () => void;
  onComplete: (message: string) => void;
};

/**
 * The selected row is a fixed review snapshot, never authorization. A synchronous
 * request guard prevents double clicks before disabled controls render. Unmount
 * aborts client work but cannot undo a command Servers may already have committed.
 */
export function ServerSuspension(props: Props) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const suspended = props.server.suspendedAt === null;
  useEffect(() => () => request.current?.abort(), []);
  async function confirm(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    props.onBusy(true);
    setError(null);
    try {
      await setServerSuspension(props.server.id, suspended, reason, controller.signal);
      if (!controller.signal.aborted)
        props.onComplete(
          `${props.server.name} (${props.server.id}): ${suspended ? 'suspension' : 'reactivation'} confirmed.`,
        );
    } catch (failure) {
      if (!controller.signal.aborted) setError(serverSuspensionMessage(failure));
    } finally {
      if (!controller.signal.aborted) props.onBusy(false);
      request.current = null;
    }
  }
  return (
    <ConfirmationForm
      {...props}
      reason={reason}
      onReason={setReason}
      error={error}
      onSubmit={confirm}
    />
  );
}

type FormProps = Props & {
  reason: string;
  onReason: (reason: string) => void;
  error: string | null;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
};

function ConfirmationForm(props: FormProps) {
  const suspend = props.server.suspendedAt === null;
  return (
    <form
      className="server-confirmation"
      aria-labelledby="server-confirmation-title"
      onSubmit={props.onSubmit}
    >
      <ConfirmationTarget server={props.server} />
      {suspend && <ReasonInput {...props} />}
      {props.error && (
        <p className="error-message" role="alert">
          {props.error}
        </p>
      )}
      {props.busy && (
        <p role="status">{suspend ? 'Suspending' : 'Reactivating'} server…</p>
      )}
      <ConfirmationActions {...props} />
    </form>
  );
}

function ConfirmationTarget({ server }: Pick<Props, 'server'>) {
  const suspend = server.suspendedAt === null;
  return (
    <>
      <h2 id="server-confirmation-title">
        Confirm server {suspend ? 'suspension' : 'reactivation'}
      </h2>
      <p>
        <strong>{server.name}</strong>
        <br />
        <code>{server.id}</code>
      </p>
      <p>
        {suspend
          ? 'Members will lose access while this server is suspended. Channels, roles and memberships will be preserved.'
          : 'Members will regain normal access to the preserved server content.'}
      </p>
    </>
  );
}

function ReasonInput(props: Pick<FormProps, 'reason' | 'onReason' | 'busy'>) {
  return (
    <label>
      Reason (optional)
      <input
        value={props.reason}
        onChange={event => props.onReason(event.target.value)}
        maxLength={500}
        disabled={props.busy}
        autoComplete="off"
      />
    </label>
  );
}

function ConfirmationActions(props: Props & { error: string | null }) {
  const suspend = props.server.suspendedAt === null;
  return (
    <div className="suspension-actions">
      <button
        autoFocus
        type="button"
        className="secondary-button"
        disabled={props.busy}
        onClick={props.onCancel}
      >
        Cancel
      </button>
      <button disabled={props.busy}>
        Confirm {suspend ? 'suspension' : 'reactivation'}
      </button>
      {props.error && (
        <button
          type="button"
          className="secondary-button"
          disabled={props.busy}
          onClick={() =>
            props.onComplete(
              'Previous command was not confirmed. Review the refreshed server status before trying again.',
            )
          }
        >
          Refresh status
        </button>
      )}
    </div>
  );
}
