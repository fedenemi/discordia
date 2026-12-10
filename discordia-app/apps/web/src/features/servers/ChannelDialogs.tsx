import {
  useCreateCategory,
  useCreateChannel,
  useDeleteChannel,
  useUpdateChannel,
  type ChannelKind,
  type ServerChannel,
} from '@discordia/shared';
import type { FormEvent, ReactNode } from 'react';

import { useServices } from '../../app/SignedIn';
import { Modal } from '../../design/overlays';
import { Button, Field, Segmented } from '../../design/primitives';
import { DialogActions, DialogError } from './ServerDialogs';

type Base = { serverId: string; onClose: () => void; onDone: () => void };

const KINDS: readonly { value: ChannelKind; label: string }[] = [
  { value: 'text', label: 'Texto' },
  { value: 'voice', label: 'Voz' },
];

type FormDialogProps = {
  title: string;
  onClose: () => void;
  onSubmit: () => void;
  error?: string;
  action: ReactNode;
  children: ReactNode;
};

/** A modal whose body is one form: Enter submits, Escape cancels. */
function FormDialog(props: FormDialogProps) {
  function submit(event: FormEvent) {
    event.preventDefault();
    props.onSubmit();
  }
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <form className="ui-form" onSubmit={submit} noValidate>
        {props.children}
        <DialogError message={props.error} />
        <DialogActions onClose={props.onClose}>{props.action}</DialogActions>
      </form>
    </Modal>
  );
}

/** Create a channel directly inside the chosen category (or General). */
export function CreateChannelDialog({
  serverId,
  categoryId,
  onClose,
  onDone,
}: Base & { categoryId: string | null }) {
  const { servers } = useServices();
  const form = useCreateChannel(
    serverId,
    onDone,
    servers,
    categoryId ?? undefined,
  );
  return (
    <FormDialog
      title="Crear un canal"
      onClose={onClose}
      onSubmit={() => void form.submit()}
      error={form.error}
      action={
        <Button type="submit" busy={form.busy}>
          Crear canal
        </Button>
      }
    >
      <Segmented
        label="Tipo de canal"
        value={form.kind}
        options={KINDS}
        onChange={form.setKind}
      />
      <Field
        label="Nombre"
        value={form.name}
        onChange={(event) => form.setName(event.target.value)}
        error={form.nameError}
        maxLength={100}
        autoFocus
      />
      <Field
        label="Tema (opcional)"
        value={form.topic}
        onChange={(event) => form.setTopic(event.target.value)}
        error={form.topicError}
      />
    </FormDialog>
  );
}

export function CreateCategoryDialog({ serverId, onClose, onDone }: Base) {
  const { servers } = useServices();
  const form = useCreateCategory(serverId, onDone, servers);
  return (
    <FormDialog
      title="Crear una categoría"
      onClose={onClose}
      onSubmit={() => void form.submit()}
      error={form.error}
      action={
        <Button type="submit" busy={form.busy}>
          Crear categoría
        </Button>
      }
    >
      <Field
        label="Nombre"
        value={form.name}
        onChange={(event) => form.setName(event.target.value)}
        error={form.nameError}
        maxLength={100}
        autoFocus
      />
    </FormDialog>
  );
}

type ChannelBase = Base & { channel: ServerChannel };

/**
 * Rename a channel or change its topic. The request carries the version shown
 * here, so an edit made meanwhile by someone else is refused, not overwritten.
 */
export function EditChannelDialog({
  serverId,
  channel,
  onClose,
  onDone,
}: ChannelBase) {
  const { servers } = useServices();
  const form = useUpdateChannel(serverId, channel, onDone, servers);
  return (
    <FormDialog
      title={`Editar #${channel.name}`}
      onClose={onClose}
      onSubmit={() => void form.submit()}
      error={form.error}
      action={
        <Button type="submit" busy={form.busy}>
          Guardar
        </Button>
      }
    >
      <Field
        label="Nombre"
        value={form.name}
        onChange={(event) => form.setName(event.target.value)}
        error={form.nameError}
        maxLength={100}
        autoFocus
      />
      <Field
        label="Tema"
        value={form.topic}
        onChange={(event) => form.setTopic(event.target.value)}
        error={form.topicError}
      />
    </FormDialog>
  );
}

/** Deleting a channel is irreversible, so its exact name must be typed. */
export function DeleteChannelDialog({
  serverId,
  channel,
  onClose,
  onDone,
}: ChannelBase) {
  const { servers } = useServices();
  const form = useDeleteChannel(serverId, channel, onDone, servers);
  return (
    <FormDialog
      title={`Eliminar #${channel.name}`}
      onClose={onClose}
      onSubmit={() => void form.submit()}
      error={form.error}
      action={
        <Button type="submit" variant="danger" busy={form.busy}>
          Eliminar canal
        </Button>
      }
    >
      <p className="ui-modal__hint">
        Se borran el canal y sus mensajes. Esta acción no se puede deshacer.
      </p>
      <Field
        label={`Escribí ${channel.name} para confirmar`}
        value={form.confirmation}
        onChange={(event) => form.setConfirmation(event.target.value)}
        autoComplete="off"
        autoFocus
      />
    </FormDialog>
  );
}
