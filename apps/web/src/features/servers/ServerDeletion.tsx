import {
  createContext,
  useContext,
  useId,
  useEffect,
  useRef,
  type ReactNode,
} from 'react';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import './server-deletion.css';
import { ManagementCard } from './ServerManagement';
import {
  useServerDeletion,
  useServerDeletionWorkspace,
  useServerDeletionPresentation,
  type ServerDeletionOperation,
  type ServerDeletionRecoveryStore,
  type ServersAdapter,
} from '@discordia/shared';
import { serverDeletionRecoveryStore } from '../../core/serverDeletionRecoveryStore';

type Workspace = ReturnType<typeof useServerDeletionWorkspace> & {
  selectedServerId?: string;
  adapter: ServersAdapter;
  store: ServerDeletionRecoveryStore;
  onTerminal: (operation: ServerDeletionOperation) => void;
  onUnavailable?: (id: string) => void;
};
const DeletionContext = createContext<Workspace | null>(null);

/** Keep intents above detail withdrawal. Restoring UUIDs only offers a manual
 * read; it never acknowledges deletion or sends a command. Logical-login keys
 * retire account reads while same-session token renewal preserves live owners.
 */
export function ServerDeletionProvider({
  selectedServerId,
  adapter,
  store = serverDeletionRecoveryStore,
  onTerminal,
  onUnavailable,
  children,
}: {
  selectedServerId?: string;
  adapter: ServersAdapter;
  store?: ServerDeletionRecoveryStore;
  onTerminal: (operation: ServerDeletionOperation) => void;
  onUnavailable?: (id: string) => void;
  children: ReactNode;
}) {
  const workspace = useServerDeletionWorkspace(store);
  return (
    <DeletionContext
      value={{
        ...workspace,
        selectedServerId,
        adapter,
        store,
        onTerminal,
        onUnavailable,
      }}
    >
      {children}
    </DeletionContext>
  );
}

/** Each server/login keeps one hook as its dialog becomes a recovery card.
 * A route change cancels unfinished consent and late callbacks, but accepted
 * operation identity remains mounted for monotonic manual progress checks.
 */
function useDeletionEntry(id: string, workspace: Workspace) {
  const form = useServerDeletion(
    id,
    workspace.adapter,
    workspace.store,
    workspace.onTerminal,
  );
  const serial = workspace.request?.id === id ? workspace.request.serial : 0;
  const unavailable = useRef(workspace.onUnavailable);
  useEffect(() => {
    unavailable.current = workspace.onUnavailable;
  }, [workspace.onUnavailable]);
  useEffect(() => {
    if (form.error?.code === 'server_unavailable') unavailable.current?.(id);
  }, [form.error, id]);
  return {
    form,
    ...useServerDeletionPresentation(
      form,
      workspace.selectedServerId,
      serial,
      workspace.restored.includes(id),
    ),
  };
}

function deletionStatus(form: ReturnType<typeof useServerDeletion>) {
  if (form.operation?.status === 'completed')
    return 'Servidor eliminado. Limpieza completada.';
  if (form.operation?.status === 'pending')
    return 'Servidor eliminado; limpieza pendiente.';
  return 'Eliminación por comprobar. La referencia guardada no confirma que el servidor se haya eliminado.';
}

const consequence =
  'Esta acción es permanente. Se eliminarán el servidor y todos sus canales, mensajes y roles. Tu cuenta y las otras comunidades se conservan.';

export function ServerDeletionAction({ serverId }: { serverId: string }) {
  const workspace = useContext(DeletionContext);
  if (!workspace?.adapter.deletion || !workspace.adapter.membership)
    return null;
  return (
    <ManagementCard title="Eliminación permanente" description={consequence}>
      <button
        type="button"
        className="servers-danger"
        onClick={() => workspace.requestDeletion(serverId)}
      >
        Eliminar servidor
      </button>
    </ManagementCard>
  );
}

export function ServerDeletionFeedback() {
  const workspace = useContext(DeletionContext);
  if (!workspace) return null;
  return (
    <section
      className="server-deletion-recovery"
      aria-label="Estado de eliminación de servidores"
    >
      {workspace.storageError && (
        <p role="alert">
          No pudimos cargar las referencias de eliminación.
          <button type="button" onClick={workspace.reload}>
            Volver a cargar referencias
          </button>
        </p>
      )}
      {workspace.ids.map((id) => (
        <DeletionEntry
          key={`${workspace.identityKey}|${id}`}
          id={id}
          workspace={workspace}
        />
      ))}
    </section>
  );
}

type Entry = ReturnType<typeof useDeletionEntry>;
function DeletionEntry({
  id,
  workspace,
}: {
  id: string;
  workspace: Workspace;
}) {
  const entry = useDeletionEntry(id, workspace);
  return (
    <>
      <DeletionDialog entry={entry} />
      {entry.feedback && <DeletionCard id={id} entry={entry} />}
    </>
  );
}

function DeletionDialog({ entry }: { entry: Entry }) {
  const title = useId();
  const modal = useWorkspaceDialog(entry.visible);
  const busy = entry.form.phase === 'submitting' || entry.form.checking;
  const dismiss = () => {
    if (!busy) entry.cancel();
  };
  return (
    <dialog
      ref={modal.dialog}
      className="workspace-dialog"
      data-state={entry.visible ? 'open' : 'closed'}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onPointerDown={(event) => {
        modal.backdropPress.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (modal.backdropPress.current && event.target === event.currentTarget)
          dismiss();
      }}
    >
      {modal.present && (
        <DeletionDialogContent
          entry={entry}
          title={title}
          heading={modal.heading}
        />
      )}
    </dialog>
  );
}

function DeletionDialogContent({
  entry,
  title,
  heading,
}: {
  entry: Entry;
  title: string;
  heading: React.RefObject<HTMLHeadingElement | null>;
}) {
  const input = useId();
  return (
    <section
      className="server-delete-confirmation"
      inert={!entry.visible}
      aria-busy={entry.form.phase === 'submitting' || entry.form.checking}
    >
      <h2 id={title} ref={heading} tabIndex={-1}>
        ¿Eliminar {entry.form.serverName ?? 'servidor'}?
      </h2>
      <p>{consequence}</p>
      <DeletionForm form={entry.form} input={input} cancel={entry.cancel} />
    </section>
  );
}

function DeletionCard({ id, entry }: { id: string; entry: Entry }) {
  const { form } = entry;
  const busy = form.phase === 'submitting' || form.checking;
  return (
    <section className="management-card" aria-label={`Eliminación de ${id}`}>
      <h2>{form.serverName ?? `Servidor ${id}`}</h2>
      <p role="status">{deletionStatus(form)}</p>
      {form.error && (
        <p role="alert" className="servers-error">
          {form.error.message}
        </p>
      )}
      {form.checking && <p role="status">Comprobando eliminación…</p>}
      {form.operation?.status !== 'completed' && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void form.checkStatus()}
        >
          Comprobar eliminación
        </button>
      )}
      <button type="button" disabled={busy} onClick={entry.dismiss}>
        Ocultar estado
      </button>
    </section>
  );
}

type Form = ReturnType<typeof useServerDeletion>;
type FormProps = { form: Form; input: string; cancel: () => void };
function canConfirm(form: Form) {
  return (
    form.isOwner === true &&
    ['confirming', 'invalid_confirmation', 'submitting'].includes(form.phase)
  );
}
function DeletionForm({ form, input, cancel }: FormProps) {
  return (
    <>
      {form.phase === 'loading' && (
        <p role="status">Comprobando propietario…</p>
      )}
      {form.phase === 'submitting' && (
        <p role="status">Solicitando eliminación…</p>
      )}
      {form.error && (
        <p role="alert" className="servers-error">
          {form.error.message}
        </p>
      )}
      {canConfirm(form) && <ConfirmationNameField form={form} input={input} />}
      <DeletionActions form={form} cancel={cancel} />
    </>
  );
}
function ConfirmationNameField({
  form,
  input,
}: Pick<FormProps, 'form' | 'input'>) {
  return (
    <label htmlFor={input}>
      Escribí el nombre del servidor: {form.serverName}
      <input
        id={input}
        value={form.confirmation}
        autoComplete="off"
        disabled={form.phase === 'submitting' || form.checking}
        onChange={(event) => form.editConfirmation(event.target.value)}
      />
    </label>
  );
}
function DeletionActions({ form, cancel }: Pick<FormProps, 'form' | 'cancel'>) {
  const busy = form.phase === 'submitting' || form.checking;
  return (
    <div className="server-delete-actions">
      <button type="button" disabled={busy} onClick={cancel}>
        Cancelar
      </button>
      {canConfirm(form) && (
        <button
          type="button"
          className="servers-danger"
          disabled={busy}
          onClick={() => void form.confirm()}
        >
          Confirmar eliminación
        </button>
      )}
      {form.phase === 'loading' && form.error && (
        <button type="button" onClick={() => void form.open()}>
          Volver a comprobar propietario
        </button>
      )}
      {form.phase === 'outcome_uncertain' && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void form.checkStatus()}
        >
          Comprobar eliminación
        </button>
      )}
    </div>
  );
}
