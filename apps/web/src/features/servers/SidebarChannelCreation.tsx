import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  ServerChannel,
  ServerDetail,
  ServersAdapter,
} from '@discordia/shared';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import { CreateChannelForm } from './CreateChannelForm';
import { CreateCategoryForm } from './CreateCategoryForm';
import './channel-edit.css';

export type SidebarCreation = {
  kind: 'channel' | 'section';
  categoryId: string | null;
};
type Props = {
  target: SidebarCreation;
  serverId: string;
  adapter: ServersAdapter;
  open: boolean;
  cancel: () => void;
  onClosed: () => void;
  created: (channel: ServerChannel) => void;
  categoryCreated: (category: ServerDetail['categories'][number]) => void;
};

/** Pending writes block dismissal; failures keep drafts through the dialog exit.
 * Section placement belongs to the existing POST, without a second move request.
 */
export function SidebarChannelCreation(props: Props) {
  const { dialog, heading, backdropPress, present } = useWorkspaceDialog(
    props.open,
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!present) props.onClosed();
  }, [present, props.onClosed]);
  const dismiss = () => {
    if (props.open && !busy) props.cancel();
  };
  const host =
    document.querySelector('.servers-shell')?.parentElement ?? document.body;
  return createPortal(
    <dialog
      ref={dialog}
      className="workspace-dialog channel-edit-dialog sidebar-create-dialog"
      data-state={props.open ? 'open' : 'closed'}
      aria-labelledby="sidebar-creation-title"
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
      <section className="channel-action-card" inert={!props.open}>
        <header className="management-card-heading">
          <h2 id="sidebar-creation-title" ref={heading} tabIndex={-1}>
            {props.target.kind === 'channel' ? 'Nuevo canal' : 'Nueva sección'}
          </h2>
          <button
            type="button"
            className="channel-edit-close"
            aria-label="Cerrar creación"
            disabled={busy}
            onClick={dismiss}
          >
            ×
          </button>
        </header>
        <SidebarCreationForm
          {...props}
          cancel={dismiss}
          onBusyChange={setBusy}
        />
      </section>
    </dialog>,
    host,
  );
}

function SidebarCreationForm(
  props: Props & { onBusyChange: (busy: boolean) => void },
) {
  const common = {
    serverId: props.serverId,
    adapter: props.adapter,
    cancel: props.cancel,
    autoFocus: false,
    onBusyChange: props.onBusyChange,
  };
  return props.target.kind === 'channel' ? (
    <CreateChannelForm
      {...common}
      categoryId={props.target.categoryId ?? undefined}
      created={props.created}
    />
  ) : (
    <CreateCategoryForm {...common} created={props.categoryCreated} />
  );
}
