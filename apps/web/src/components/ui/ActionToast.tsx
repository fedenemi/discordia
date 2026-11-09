import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ActionToastProvider,
  useActionToasts,
  useActionToastMessage,
  useActionToastExpiry,
  useCopyActionError,
  type ActionToast as Notice,
} from '@discordia/shared';
import './action-toast.css';

export function ToastProvider({ children }: { children?: ReactNode }) {
  return (
    <ActionToastProvider>
      {children}
      <ToastLifetime />
      <ToastViewport />
    </ActionToastProvider>
  );
}
function ToastLifetime() {
  useActionToastExpiry();
  return null;
}

/** Declarative feedback also works in isolated feature previews. Production
 * uses the application provider so closing a form preserves its notification. */
export function ActionToast({
  message,
  tone = 'error',
}: {
  message?: string;
  tone?: Notice['tone'];
}) {
  const toasts = useActionToasts();
  if (!toasts)
    return (
      <ToastProvider>
        <Publish message={message} tone={tone} />
      </ToastProvider>
    );
  return <Publish message={message} tone={tone} />;
}
function Publish({
  message,
  tone,
}: {
  message?: string;
  tone: Notice['tone'];
}) {
  useActionToastMessage(message, tone);
  return null;
}

/** A body portal is inert behind showModal(). Move the viewport into the last
 * open dialog, then back to the body on dismissal, keeping copy/close reachable
 * without introducing another modal or stealing focus. */
function useToastSurface() {
  const [surface, setSurface] = useState<Element>(document.body);
  useEffect(() => {
    const update = () => {
      const dialogs = document.querySelectorAll('dialog[open]');
      setSurface(dialogs[dialogs.length - 1] ?? document.body);
    };
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    update();
    return () => observer.disconnect();
  }, []);
  return surface;
}
export function ToastViewport() {
  const toasts = useActionToasts();
  const surface = useToastSurface();
  if (!toasts?.items.length) return null;
  return createPortal(
    <div className="action-toasts" aria-label="Notificaciones de acciones">
      {toasts.items.slice(0, 1).map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          dismiss={() => toasts.dismiss(item.id)}
        />
      ))}
    </div>,
    surface,
  );
}
function ToastCard({ item, dismiss }: { item: Notice; dismiss: () => void }) {
  const {
    feedback: copy,
    pending,
    copy: copyError,
  } = useCopyActionError(
    item.message,
    (text) => navigator.clipboard.writeText(text),
    'No se pudo copiar. Seleccioná el mensaje y copialo manualmente.',
  );
  const isMention = item.source === 'notification-mention';
  return (
    <div
      className={`action-toast action-toast--${item.tone}${
        item.source ? ` action-toast--${item.source}` : ''
      }`}
    >
      <span className="action-toast__icon" aria-hidden="true">
        {isMention ? '@' : item.tone === 'success' ? '✓' : '!'}
      </span>
      <div className="action-toast__content">
        <span role={item.tone === 'error' ? 'alert' : 'status'}>
          {item.message}
        </span>
        {copy && <small role="status">{copy}</small>}
      </div>
      {item.tone === 'error' && (
        <ErrorActions pending={pending} copy={copyError} dismiss={dismiss} />
      )}
    </div>
  );
}

function ErrorActions({
  pending,
  copy,
  dismiss,
}: {
  pending: boolean;
  copy: () => Promise<void>;
  dismiss: () => void;
}) {
  return (
    <>
      <button
        type="button"
        aria-label="Copiar error"
        disabled={pending}
        onClick={() => void copy()}
      >
        ⧉
      </button>
      <button type="button" aria-label="Cerrar notificación" onClick={dismiss}>
        ×
      </button>
    </>
  );
}
