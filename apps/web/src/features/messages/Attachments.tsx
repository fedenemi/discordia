import { useEffect, useRef, useState } from 'react';
import {
  MessageAttachmentError,
  createGatewayMessageAttachments,
  getActiveSession,
  type MessageAttachment,
  type useAttachmentDraft,
} from '@discordia/shared';
import { loadWebConfig } from '../../core/config';
import { prepareWebMessageAttachment } from '../../core/webMessageAttachments';
export function AttachmentPicker({
  draft,
  disabled = false,
}: {
  draft: ReturnType<typeof useAttachmentDraft>;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const unavailable = disabled || draft.busy || draft.locked;
  return (
    <>
      <button
        type="button"
        className="message-attach"
        aria-label="Adjuntar archivos"
        title="Adjuntar archivos"
        disabled={unavailable}
        onClick={() => input.current?.click()}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m21.4 11-8.7 8.7a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
        </svg>
      </button>
      <input
        ref={input}
        hidden
        aria-label="Seleccionar archivos"
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,application/pdf"
        disabled={unavailable}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void draft.add(async (signal) => {
            if (files.length + draft.files.length > 5)
              throw new MessageAttachmentError('invalid');
            return Promise.all(
              files.map((file) => prepareWebMessageAttachment(file, signal)),
            );
          });
        }}
      />
    </>
  );
}

export function AttachmentDraftPreview({
  draft,
}: {
  draft: ReturnType<typeof useAttachmentDraft>;
}) {
  if (!draft.files.length && !draft.busy && !draft.error) return null;
  return (
    <div className="message-attachments">
      {draft.files.map((file, index) => (
        <div key={index}>
          {file.filename} · {(file.bytes.length / 1024).toFixed(0)} KiB{' '}
          <button
            type="button"
            disabled={draft.busy || draft.locked}
            onClick={() => draft.remove(index)}
            aria-label={`Quitar ${file.filename}`}
          >
            Quitar
          </button>
        </div>
      ))}
      {draft.busy && <p role="status">Preparando o enviando archivos…</p>}
      {draft.error && <p role="alert">{draft.error}</p>}
    </div>
  );
}
export function MessageAttachments({
  files = [],
}: {
  files?: readonly MessageAttachment[];
}) {
  const identity = getActiveSession()?.identity.sessionId;
  return (
    <div className="message-attachments">
      {files.map((file) => (
        <Attachment key={`${identity}:${file.id}`} file={file} />
      ))}
    </div>
  );
}
function Attachment({ file }: { file: MessageAttachment }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = '';
    void createGatewayMessageAttachments(loadWebConfig().apiBaseUrl)
      .download(file, controller.signal)
      .then((bytes) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(
          new Blob([Uint8Array.from(bytes)], { type: file.content_type }),
        );
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Adjunto no disponible.');
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file]);
  return (
    <div>
      {url && file.content_type.startsWith('image/') && (
        <img
          src={url}
          alt={file.filename}
          style={{ maxWidth: '100%', maxHeight: 280, objectFit: 'contain' }}
        />
      )}
      {url ? (
        <a href={url} download={file.filename}>
          Descargar {file.filename}
        </a>
      ) : (
        <span role="status">{error || `Cargando ${file.filename}…`}</span>
      )}
    </div>
  );
}
