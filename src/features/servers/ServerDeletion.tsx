import { useEffect, useRef, useState, type FormEvent } from 'react';

import { deleteServer, deletionMessage, type ServerDeletionOperation } from './deletion';
import { type ServerSummary } from './servers';

type Props = { server: ServerSummary; onAccepted: () => void; onClose: () => void };

/**
 * Keep the reviewed target and accepted operation independent of directory reads.
 * Only valid acceptance enables status checks. Abort stops client work, never a
 * deletion Servers may have committed. The ref rejects clicks before React rerenders.
 */
function useServerDeletion(server: ServerSummary, onAccepted: () => void) {
  const [confirmation, setConfirmation] = useState('');
  const [operation, setOperation] = useState<ServerDeletionOperation>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const { id, name } = server;
  useEffect(() => () => request.current?.abort(), []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current || (!operation && confirmation.trim() !== name)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const result = await deleteServer(id, name, controller.signal, operation);
      if (controller.signal.aborted) return;
      setOperation(result);
      if (!operation) onAccepted();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(deletionMessage(cause, !!operation));
        if (!operation) setConfirmation('');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }
  return { confirmation, setConfirmation, operation, error, busy, submit };
}

type DeletionState = ReturnType<typeof useServerDeletion>;

export function ServerDeletion({ server, onAccepted, onClose }: Props) {
  const state = useServerDeletion(server, onAccepted);
  return (
    <section
      className="server-deletion"
      aria-labelledby="server-deletion-title"
      aria-busy={state.busy}
    >
      <h2 id="server-deletion-title">
        {state.operation ? 'Server deletion' : 'Confirm server deletion'}
      </h2>
      <p>
        Server: <strong>{server.name}</strong> <code>{server.id}</code>
      </p>
      {state.error && (
        <p role="alert" className="error-message">
          {state.error}
        </p>
      )}
      {state.operation ? (
        <DeletionProgress
          operation={state.operation}
          busy={state.busy}
          onSubmit={state.submit}
          onClose={onClose}
        />
      ) : (
        <DeletionConfirmation name={server.name} state={state} onClose={onClose} />
      )}
    </section>
  );
}

function DeletionConfirmation({
  name,
  state,
  onClose,
}: {
  name: string;
  state: DeletionState;
  onClose: () => void;
}) {
  return (
    <form onSubmit={event => void state.submit(event)}>
      <p>
        This permanently removes the server, its channels, roles, memberships, messages
        and notification data. This cannot be undone.
      </p>
      <label htmlFor="deletion-name">Type the exact server name to confirm</label>
      <input
        id="deletion-name"
        autoFocus
        value={state.confirmation}
        maxLength={100}
        disabled={state.busy}
        autoComplete="off"
        spellCheck={false}
        onChange={event => state.setConfirmation(event.target.value)}
      />
      {state.busy && <p role="status">Submitting deletion…</p>}
      <div className="suspension-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={state.busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button disabled={state.busy || state.confirmation.trim() !== name}>
          Confirm deletion
        </button>
      </div>
    </form>
  );
}

function DeletionProgress({
  operation,
  busy,
  onSubmit,
  onClose,
}: {
  operation: ServerDeletionOperation;
  busy: boolean;
  onSubmit: (event: FormEvent) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <div>
      <p role="status">
        {operation.status === 'pending'
          ? 'Server inaccessible; cleanup pending.'
          : 'Server permanently deleted. Cleanup is complete.'}
      </p>
      <p>
        Operation: <code>{operation.deletionEventId}</code>
      </p>
      {operation.status === 'pending' && (
        <form onSubmit={event => void onSubmit(event)}>
          <button disabled={busy}>
            {busy ? 'Checking deletion status…' : 'Check deletion status'}
          </button>
        </form>
      )}
      <button className="secondary-button" disabled={busy} onClick={onClose}>
        Dismiss
      </button>
      <p className="description">
        Deletion continues if you leave this page. This view is kept only while the page
        remains open.
      </p>
    </div>
  );
}
