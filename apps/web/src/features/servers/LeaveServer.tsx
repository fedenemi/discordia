import {
  useActionToasts,
  useServerDeparture,
  type MembershipAdapter,
  type ServerSummary,
} from '@discordia/shared';
import { useId } from 'react';

import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';

type Form = ReturnType<typeof useServerDeparture>;
type Props = {
  server: ServerSummary;
  adapter: MembershipAdapter;
  departed: () => void;
};

/** Reuse workspace modal focus containment and pending-operation dismissal rules. */
export function LeaveServer({ server, adapter, departed }: Props) {
  const publish = useActionToasts()?.publish;
  const form = useServerDeparture(server.id, adapter, () => {
    publish?.('Saliste del servidor.');
    departed();
  });
  const title = useId();
  const { dialog, heading, backdropPress } = useWorkspaceDialog(form.visible);
  const dismiss = () => {
    if (!form.busy) form.cancel();
  };
  return (
    <>
      <button
        type="button"
        className="servers-danger server-panel-manage"
        onClick={() => void form.open()}
      >
        Salir del servidor
      </button>
      <dialog
        ref={dialog}
        className="workspace-dialog"
        data-state={form.visible ? 'open' : 'closed'}
        aria-labelledby={title}
        onCancel={(event) => {
          event.preventDefault();
          dismiss();
        }}
        onPointerDown={(event) => {
          backdropPress.current = event.target === event.currentTarget;
        }}
        onClick={(event) => {
          if (backdropPress.current && event.target === event.currentTarget)
            dismiss();
        }}
      >
        <DepartureContent
          form={form}
          name={server.name}
          title={title}
          heading={heading}
        />
      </dialog>
    </>
  );
}

function DepartureContent({
  form,
  name,
  title,
  heading,
}: {
  form: Form;
  name: string;
  title: string;
  heading: React.RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <section
      className="server-delete-confirmation"
      inert={!form.visible}
      aria-busy={form.busy}
    >
      <h2 id={title} ref={heading} tabIndex={-1}>
        ¿Salir de {name}?
      </h2>
      <p>
        Vas a perder el acceso a sus canales. Tu cuenta y tus mensajes se
        conservan.
      </p>
      {form.busy && <p role="status">Comprobando membresía…</p>}
      {form.error && (
        <p className="servers-error" role="alert">
          {form.error}
        </p>
      )}
      <DepartureActions form={form} />
    </section>
  );
}

function DepartureActions({ form }: { form: Form }) {
  return (
    <div className="server-delete-actions">
      <button type="button" disabled={form.busy} onClick={form.cancel}>
        Cancelar
      </button>
      {!form.membership || form.uncertain || form.membership.isOwner ? (
        <button
          type="button"
          disabled={form.busy}
          onClick={() => void form.check()}
        >
          Comprobar membresía
        </button>
      ) : (
        <button
          type="button"
          className="servers-danger"
          disabled={form.busy}
          onClick={() => void form.confirm()}
        >
          Confirmar salida
        </button>
      )}
    </div>
  );
}
