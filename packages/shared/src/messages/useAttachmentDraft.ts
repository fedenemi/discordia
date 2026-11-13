import { getSessionState, subscribeToSession } from '../auth/activeSession';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  MessageAttachmentUpload,
  type MessageAttachmentFile,
} from './attachmentUpload';
import {
  MessageAttachmentError,
  MAX_MESSAGE_ATTACHMENTS,
  type AttachmentDestination,
} from './attachments';
import { createGatewayMessageAttachments } from './gatewayMessageAttachments';

/** Retain an immutable attempt across explicit retries; retire unsent files on
 * navigation. Submitted references cannot be cancelled while an ACK is uncertain.
 */
export function useAttachmentDraft(
  key: string,
  destination: AttachmentDestination,
  base: string | (() => string),
  createId?: () => string,
) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const login = session.session?.identity.sessionId;
  const [files, setFiles] = useState<readonly MessageAttachmentFile[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const attempt = useRef<MessageAttachmentUpload | undefined>(undefined);
  const unsubscribe = useRef<(() => void) | undefined>(undefined);
  const generation = useRef(0);
  const controller = useRef(new AbortController());
  useEffect(() => {
    const token = ++generation.current;
    controller.current = new AbortController();
    setFiles([]);
    setError('');
    setBusy(false);
    attempt.current = undefined;
    setLocked(false);
    return () => {
      generation.current++;
      controller.current.abort();
      unsubscribe.current?.();
      const previous = attempt.current;
      if (
        previous &&
        !['submitted', 'confirmed'].includes(previous.getSnapshot().state)
      ) {
        // The transport may still be settling; expiry covers cleanup that cannot run.
        if (!previous.getSnapshot().busy)
          void previous.cancel(new AbortController().signal).catch(() => {});
      }
      if (generation.current === token) attempt.current = undefined;
    };
  }, [key, login]);
  async function add(
    prepare: (signal: AbortSignal) => Promise<readonly MessageAttachmentFile[]>,
  ) {
    if (busy || attempt.current) return;
    const token = generation.current;
    setBusy(true);
    setError('');
    try {
      const selected = await prepare(controller.current.signal);
      if (token !== generation.current) return;
      if (files.length + selected.length > MAX_MESSAGE_ATTACHMENTS)
        throw new MessageAttachmentError('invalid');
      setFiles([...files, ...selected]);
    } catch (failure) {
      if (token === generation.current)
        setError(
          failure instanceof MessageAttachmentError
            ? failure.message
            : 'No pudimos seleccionar los archivos.',
        );
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  async function send(
    content: string,
    deliver: (upload: MessageAttachmentUpload) => Promise<void>,
  ) {
    if (busy || !files.length) return;
    const token = generation.current;
    setBusy(true);
    setError('');
    try {
      attempt.current ??= new MessageAttachmentUpload(
        createGatewayMessageAttachments(
          typeof base === 'string' ? base : base(),
        ),
        destination,
        content,
        files,
        createId,
      );
      const upload = attempt.current;
      setLocked(true);
      unsubscribe.current?.();
      unsubscribe.current = upload.subscribe(() => {
        if (
          token === generation.current &&
          upload.getSnapshot().state === 'confirmed'
        ) {
          setFiles([]);
          setLocked(false);
          attempt.current = undefined;
        }
      });
      await deliver(upload);
      if (
        token === generation.current &&
        upload.getSnapshot().state === 'confirmed'
      ) {
        setFiles([]);
        setLocked(false);
        attempt.current = undefined;
      }
    } catch (failure) {
      if (token === generation.current)
        setError(
          failure instanceof MessageAttachmentError
            ? failure.message
            : 'No pudimos enviar los adjuntos.',
        );
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  return {
    files,
    busy,
    error,
    locked,
    add,
    send,
    remove(index: number) {
      if (!busy && !attempt.current)
        setFiles(files.filter((_, position) => position !== index));
    },
  };
}
