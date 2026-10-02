// apps/web/src/features/servers/server-details/DeleteChannelButton.tsx

import { useRef } from 'react';
import { Trash2 } from 'lucide-react';
import { type ServerChannel, type ServersAdapter } from '@discordia/shared';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  deleted: () => void;
}>;

export function DeleteChannelButton({
  serverId,
  channel,
  adapter,
  deleted,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const open = () => {
    dialogRef.current?.showModal();
  };

  const close = () => {
    dialogRef.current?.close();
  };

  return (
    <>
      <button
        type="button"
        className="server-channel-delete"
        onClick={open}
        aria-label={`Eliminar canal ${channel.name}`}
        title={`Eliminar ${channel.name}`}
      >
        <Trash2 size={15} aria-hidden="true" />
      </button>

      <dialog
        ref={dialogRef}
        className="dialog"
        onCancel={close}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            close();
          }
        }}
      >
        <DeleteChannelConfirmation
          serverId={serverId}
          channel={channel}
          adapter={adapter}
          cancel={close}
          deleted={() => {
            close();
            deleted();
          }}
        />
      </dialog>
    </>
  );
}
