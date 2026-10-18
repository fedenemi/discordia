import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { ServerSummary } from '@discordia/shared';
import type { useMarkServerRead } from './useMarkServerRead';

export type ServerMenuTarget = {
  server: ServerSummary;
  trigger: HTMLButtonElement;
  x: number;
  y: number;
};

export function serverMenuTarget(
  event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>,
  server: ServerSummary,
): ServerMenuTarget {
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    server,
    trigger: event.currentTarget,
    x: 'clientX' in event && event.clientX ? event.clientX : rect.left,
    y: 'clientY' in event && event.clientY ? event.clientY : rect.bottom,
  };
}

type Props = {
  target: ServerMenuTarget;
  close: (target: ServerMenuTarget) => void;
  open: (id: string) => void;
  read: ReturnType<typeof useMarkServerRead>;
};

function moveMenuFocus(
  event: KeyboardEvent<HTMLDivElement>,
  close: () => void,
) {
  if (event.key === 'Tab' || event.key === 'Escape') {
    event.preventDefault();
    close();
    return;
  }
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    ),
  );
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) %
          items.length;
  items[next]?.focus();
}

/** A native modal top layer escapes rail/list clipping, contains focus, and takes
 * Escape before the rail. Position is clamped after measurement, including short
 * viewports; dismissal restores the existing card without navigating it. */
function useServerMenu(target: ServerMenuTarget, close: Props['close']) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const menu = dialog.current!;
    menu.style.left = '8px';
    menu.style.top = '8px';
    menu.showModal();
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(target.x, innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(target.y, innerHeight - bounds.height - 8))}px`;
    return () => {
      menu.close();
      if (target.trigger.isConnected) target.trigger.focus();
    };
  }, [target]);
  useEffect(() => {
    const moved = (event: Event) => {
      if (
        event.target instanceof Node &&
        dialog.current?.contains(event.target)
      )
        return;
      close(target);
    };
    window.addEventListener('resize', moved);
    window.addEventListener('scroll', moved, true);
    return () => {
      window.removeEventListener('resize', moved);
      window.removeEventListener('scroll', moved, true);
    };
  }, [target, close]);
  return dialog;
}

function ServerMenuItems({
  serverId,
  dismiss,
  open,
  read,
}: Pick<Props, 'open' | 'read'> & { serverId: string; dismiss: () => void }) {
  return (
    <div
      role="menu"
      aria-label="Acciones del servidor"
      onKeyDown={(event) => {
        event.stopPropagation();
        moveMenuFocus(event, dismiss);
      }}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          dismiss();
          open(serverId);
        }}
      >
        Abrir servidor
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!read.available || Boolean(read.pending)}
        onClick={() =>
          void read.mark(serverId).then((success) => {
            if (success) dismiss();
          })
        }
      >
        {read.pending === serverId ? 'Marcando…' : 'Marcar todo como leído'}
      </button>
    </div>
  );
}

export function ServerContextMenu({ target, close, open, read }: Props) {
  const dialog = useServerMenu(target, close);
  const dismiss = () => {
    if (!dialog.current?.open) return;
    dialog.current.close();
    close(target);
    if (target.trigger.isConnected) target.trigger.focus();
  };
  return (
    <dialog
      ref={dialog}
      className="server-context-menu"
      aria-label={`Acciones de ${target.server.name}`}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <p className="server-context-name">{target.server.name}</p>
      <ServerMenuItems
        serverId={target.server.id}
        dismiss={dismiss}
        open={open}
        read={read}
      />
      {!read.available && <p>La actividad sin leer no está disponible.</p>}
      {read.feedback?.serverId === target.server.id && (
        <p role={read.feedback.error ? 'alert' : 'status'}>
          {read.feedback.message}
        </p>
      )}
    </dialog>
  );
}
