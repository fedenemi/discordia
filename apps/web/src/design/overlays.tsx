import { useActionToastExpiry, useActionToasts } from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';

import { Icon } from './icons';
import { popIn, riseIn } from './motion';
import './overlays.css';

type ModalProps = {
  title: string;
  onClose: () => void;
  children: ReactNode;
};

/**
 * Centred dialog over a blurred scrim. Escape and a click on the scrim close
 * it, and focus returns to the control that opened it, so keyboard users land
 * where they were. Render it conditionally inside `AnimatePresence` to animate
 * its exit.
 */
export function Modal({ title, onClose, children }: ModalProps) {
  const titleId = useId();
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    if (!card.current?.contains(document.activeElement)) card.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    // Listen on the window: focus can fall back to the page body when the
    // focused control inside the dialog is removed, and Escape must still work.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <motion.div
      className="ui-scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={card}
        className="ui-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        variants={popIn}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        <h2 id={titleId} className="ui-modal__title">
          {title}
        </h2>
        {children}
      </motion.div>
    </motion.div>
  );
}

export type MenuItem = {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  /** Marks the current choice in a group of alternatives. */
  checked?: boolean;
  disabled?: boolean;
};

export type MenuAnchor = { x: number; y: number };

type MenuProps = {
  label: string;
  anchor: MenuAnchor;
  items: readonly MenuItem[];
  onClose: () => void;
};

function moveFocus(list: HTMLElement, key: string) {
  const items = [...list.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const current = items.indexOf(document.activeElement as HTMLElement);
  const last = items.length - 1;
  const next =
    key === 'ArrowDown'
      ? current >= last
        ? 0
        : current + 1
      : key === 'ArrowUp'
        ? current <= 0
          ? last
          : current - 1
        : key === 'Home'
          ? 0
          : last;
  items[next]?.focus();
}

/**
 * Context menu opened at pointer (or element) coordinates. It keeps itself
 * inside the viewport, moves focus with the arrow keys, and closes on Escape,
 * on a choice, or on any press outside.
 */
function useMenuPlacement(anchor: MenuAnchor, onClose: () => void) {
  const list = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(anchor);

  useLayoutEffect(() => {
    const box = list.current?.getBoundingClientRect();
    if (!box) return;
    setPosition({
      x: Math.max(4, Math.min(anchor.x, window.innerWidth - box.width - 4)),
      y: Math.max(4, Math.min(anchor.y, window.innerHeight - box.height - 4)),
    });
    list.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [anchor]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!list.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('mousedown', outside);
    return () => window.removeEventListener('mousedown', outside);
  }, [onClose]);

  return { list, position };
}

export function Menu({ label, anchor, items, onClose }: MenuProps) {
  const { list, position } = useMenuPlacement(anchor, onClose);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') onClose();
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      moveFocus(event.currentTarget, event.key);
    }
  }

  return (
    <motion.div
      ref={list}
      className="ui-menu"
      role="menu"
      aria-label={label}
      style={{ left: position.x, top: position.y }}
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={item.checked}
          disabled={item.disabled}
          className={`ui-menu__item ${item.danger ? 'is-danger' : ''}`}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.label}
          {item.checked ? <span aria-hidden="true">✓</span> : null}
        </button>
      ))}
    </motion.div>
  );
}

/**
 * Renders the shared toast queue. Only the first notice is visible; successes
 * expire on the shared timer and errors stay until dismissed, so a failure is
 * never lost while the user is looking elsewhere.
 */
export function ToastHost() {
  const toasts = useActionToasts();
  useActionToastExpiry();
  const active = toasts?.items[0];
  return (
    <div className="ui-toasts" aria-live="polite">
      <AnimatePresence mode="wait">
        {active ? (
          <motion.div
            key={active.id}
            className={`ui-toast ui-toast--${active.tone}`}
            role={active.tone === 'error' ? 'alert' : 'status'}
            variants={riseIn}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <span>{active.message}</span>
            <button
              type="button"
              className="ui-toast__close"
              aria-label="Cerrar aviso"
              onClick={() => toasts?.dismiss(active.id)}
            >
              <Icon name="close" size={14} />
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
