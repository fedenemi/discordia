import {
  createServerRequestId,
  useModerationReportSubmission,
  type ChannelMessage,
} from '@discordia/shared';
import { useEffect, useRef, type FormEvent } from 'react';

import { useServices } from '../../app/SignedIn';
import { Modal } from '../../design/overlays';
import { Button, Field } from '../../design/primitives';
import { DialogActions, DialogError } from '../servers/ServerDialogs';
import type { Chat } from './MessageRow';

/**
 * Confirm a deletion started from a message. The shared hook owns the pending
 * and recovery states, so this dialog only reflects them: it cannot be
 * dismissed while the request is in flight.
 */
export function DeleteMessageDialog({ chat }: { chat: Chat }) {
  const deleting = chat.deleting;
  if (!deleting) return null;
  const message = chat.messages.find((item) => item.id === deleting.messageId);
  return (
    <Modal title="Eliminar mensaje" onClose={chat.cancelDelete}>
      <p className="ui-modal__hint">
        El mensaje se borra para todos. Esta acción no se puede deshacer.
      </p>
      {message?.content ? (
        <blockquote className="dialog-quote">{message.content}</blockquote>
      ) : null}
      <DialogError message={deleting.error} />
      <DialogActions onClose={chat.cancelDelete}>
        <Button
          variant="danger"
          busy={deleting.pending || deleting.recovering}
          disabled={!chat.canConfirmDelete}
          onClick={() => void chat.confirmDelete()}
        >
          Eliminar
        </Button>
      </DialogActions>
    </Modal>
  );
}

type ReportProps = {
  serverId: string;
  message: ChannelMessage;
  onClose: () => void;
};

/**
 * Report a message to the server's moderators with a written reason. The
 * request id is fixed when the dialog opens, so retrying after an uncertain
 * result cannot file the same report twice.
 */
export function ReportMessageDialog({
  serverId,
  message,
  onClose,
}: ReportProps) {
  const { moderation } = useServices();
  const report = useModerationReportSubmission(
    serverId,
    moderation,
    createServerRequestId,
  );
  const { select } = report;
  const selected = useRef(false);
  useEffect(() => {
    if (selected.current) return;
    selected.current = true;
    select(
      { type: 'message', channelId: message.channelId, messageId: message.id },
      'mensaje',
    );
  }, [select, message]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await report.submit()) onClose();
  }

  return (
    <Modal title="Reportar mensaje" onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        {report.available ? null : (
          <p className="ui-modal__error" role="alert">
            Los reportes no están disponibles en este momento.
          </p>
        )}
        <Field
          label="Motivo"
          value={report.reason}
          onChange={(event) => report.setReason(event.target.value)}
          error={report.reason ? report.validationError : undefined}
          maxLength={500}
          autoFocus
        />
        <DialogError
          message={
            report.duplicate
              ? 'Ya reportaste este mensaje.'
              : report.error?.message
          }
        />
        <DialogActions onClose={onClose}>
          <Button
            type="submit"
            variant="danger"
            busy={report.busy}
            disabled={!report.available || Boolean(report.validationError)}
          >
            {report.uncertain ? 'Reintentar' : 'Reportar'}
          </Button>
        </DialogActions>
      </form>
    </Modal>
  );
}
