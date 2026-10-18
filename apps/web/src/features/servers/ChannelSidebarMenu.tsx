import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { ServerDetail } from '@discordia/shared';
import type { SidebarMenuItem } from './ChannelGroups';

export type SidebarMenuTarget = SidebarMenuItem & {
  trigger: HTMLElement;
  x: number;
  y: number;
};
type Props = {
  target: SidebarMenuTarget;
  categories: ServerDetail['categories'];
  close: () => void;
  createChannel: () => void;
  createSection: () => void;
  edit: () => void;
  remove: () => void;
  move: (categoryId: string | null) => void;
};

/** The native top layer escapes sidebar/drawer clipping and returns opener focus. */
function useChannelMenu(target: SidebarMenuTarget, close: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(target.x, innerWidth - bounds.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(target.y, innerHeight - bounds.height - 8))}px`;
    element.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => {
      element.close();
      if (
        target.trigger.isConnected &&
        !target.trigger.closest('[hidden]') &&
        !target.trigger.matches(':disabled')
      )
        target.trigger.focus();
    };
  }, [target]);
  useEffect(() => {
    const moved = (event: Event) => {
      if (
        event.target instanceof Node &&
        dialog.current?.contains(event.target)
      )
        return;
      close();
    };
    window.addEventListener('resize', moved);
    window.addEventListener('scroll', moved, true);
    return () => {
      window.removeEventListener('resize', moved);
      window.removeEventListener('scroll', moved, true);
    };
  }, [close]);
  return dialog;
}

export function ChannelSidebarMenu(props: Props) {
  const dialog = useChannelMenu(props.target, props.close);
  const action = (callback: () => void) => {
    props.close();
    callback();
  };
  return (
    <dialog
      ref={dialog}
      className="channel-sidebar-menu"
      aria-label="Acciones de canales"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        props.close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.close();
      }}
    >
      <p>{props.target.channel?.name ?? props.target.categoryName}</p>
      <div role="menu" aria-label="Acciones" onKeyDown={menuFocus}>
        <button
          type="button"
          role="menuitem"
          onClick={() => action(props.createChannel)}
        >
          Crear canal
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => action(props.createSection)}
        >
          Crear sección
        </button>
        {props.target.channel && (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => action(props.edit)}
            >
              Editar canal
            </button>
            <button
              type="button"
              role="menuitem"
              className="channel-sidebar-danger"
              onClick={() => action(props.remove)}
            >
              Eliminar canal
            </button>
          </>
        )}
      </div>
      {props.target.channel && (
        <label className="channel-sidebar-move">
          Mover a sección
          <select
            value={props.target.categoryId ?? ''}
            aria-label="Mover canal a sección"
            onChange={(event) => {
              const destination = event.currentTarget.value || null;
              if (destination !== props.target.categoryId)
                action(() => props.move(destination));
            }}
          >
            <option value="">General</option>
            {props.categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </dialog>
  );
}

function menuFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]',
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
