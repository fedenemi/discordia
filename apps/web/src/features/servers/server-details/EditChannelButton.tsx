// apps/web/src/features/servers/server-details/EditChannelButton.tsx

import { useRef } from 'react';
import { Pencil } from 'lucide-react';
import { type ServerChannel, type ServersAdapter } from '@discordia/shared';
import { EditChannelForm } from './EditChannelForm';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  updated: (channel: ServerChannel) => void;
}>;

export function EditChannelButton({
  serverId,
  channel,
  adapter,
  updated,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const open = () => {
    dialogRef.current?.showModal();
  };

  const close = () => {
    dialogRef.current?.close();
  };

  const label = `Editar canal de ${channel.kind === 'text' ? 'texto' : 'voz'} ${channel.name}`;

  return (
    <>
      <button
        type="button"
        className="server-channel-edit"
        onClick={open}
        aria-label={label}
        title={`Editar ${channel.name}`}
      >
        <Pencil size={15} aria-hidden="true" />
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
        <EditChannelForm
          serverId={serverId}
          channel={channel}
          adapter={adapter}
          cancel={close}
          updated={(channel) => {
            close();
            updated(channel);
          }}
        />
      </dialog>
    </>
  );
}
