// apps/web/src/features/servers/server-details/CreateChannelButton.tsx

import { useRef } from 'react';
import { Plus } from 'lucide-react';
import { type ServerChannel, type ServersAdapter } from '@discordia/shared';
import { CreateChannelForm } from './CreateChannelForm';

type Props = Readonly<{
  serverId: string;
  adapter: ServersAdapter;
  created: (channel: ServerChannel) => void;
}>;

export function CreateChannelButton({ serverId, adapter, created }: Props) {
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
        className="server-side-add"
        onClick={open}
        aria-label="Crear canal"
      >
        <Plus size={18} aria-hidden="true" />
      </button>

      <dialog
        ref={dialogRef}
        className="create-channel-dialog"
        onCancel={close}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            close();
          }
        }}
      >
        <CreateChannelForm
          serverId={serverId}
          adapter={adapter}
          cancel={close}
          created={(channel) => {
            close();
            created(channel);
          }}
        />
      </dialog>
    </>
  );
}
