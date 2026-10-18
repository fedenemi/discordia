import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react';

/** Navigation runs once after press feedback. A changed server, explicit dismissal
 * or mouse departure collapses the rail; modal menu focus/dismissal must not.
 * Route/session replacement cancels pending selection, and live reduced motion
 * flushes an accepted click without waiting for its animation. */
export function useServerRail(routeKey: string) {
  const serverId = routeKey.match(/^server\/([^/]+)/)?.[1];
  const previousServer = useRef(serverId);
  const [expanded, setExpanded] = useState(false);
  const [pressing, setPressing] = useState<string>();
  const reduced = useRef(false);
  const suppressed = useRef(false);
  const pointerInside = useRef(false);
  const focusSuppressed = useRef(false);
  const pending = useRef<(() => void) | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gesture = useRef<
    { x: number; y: number; claimed: boolean } | undefined
  >(undefined);
  const ignoreClick = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);

  const close = useCallback((restoreFocus = false) => {
    suppressed.current = pointerInside.current;
    focusSuppressed.current = true;
    setExpanded(false);
    if (restoreFocus) toggle.current?.focus();
  }, []);
  // Hover may expand while focus is on the body after main becomes inert.
  // Listen outside the panel too, without intercepting Escape while collapsed.
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return;
      event.preventDefault();
      close(true);
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [expanded, close]);
  function finish() {
    const action = pending.current;
    pending.current = undefined;
    clearTimeout(timer.current);
    setPressing(undefined);
    action?.();
  }
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const update = () => {
      reduced.current = query?.matches ?? false;
      if (reduced.current && pending.current) finish();
    };
    update();
    query?.addEventListener('change', update);
    return () => query?.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (previousServer.current !== serverId) {
      previousServer.current = serverId;
      close();
    }
    setPressing(undefined);
    return () => {
      clearTimeout(timer.current);
      pending.current = undefined;
    };
  }, [routeKey, serverId, close]);

  function select(id: string, action: () => void) {
    if (pending.current || ignoreClick.current) return;
    pending.current = action;
    setPressing(id);
    if (reduced.current) return finish();
    timer.current = setTimeout(finish, 120);
  }
  function pointerMove(event: PointerEvent<HTMLElement>) {
    const start = gesture.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (
      !start.claimed &&
      Math.abs(dy) > 12 &&
      Math.abs(dx) <= Math.abs(dy) * 1.5
    ) {
      gesture.current = undefined;
    } else if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      start.claimed = true;
      ignoreClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }
  function pointerUp(event: PointerEvent<HTMLElement>) {
    const start = gesture.current;
    gesture.current = undefined;
    if (!start?.claimed) return;
    if (event.clientX - start.x > 48) setExpanded(true);
    if (event.clientX - start.x < -48) close();
  }
  return {
    expanded,
    pressing,
    toggle,
    close,
    select,
    events: {
      onPointerEnter: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType === 'mouse') pointerInside.current = true;
        if (
          event.pointerType === 'mouse' &&
          !suppressed.current &&
          !pending.current
        )
          setExpanded(true);
      },
      onPointerLeave: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType !== 'mouse') return;
        pointerInside.current = false;
        suppressed.current = false;
        if (
          document.querySelector('dialog[open]') ||
          (event.target instanceof Element && event.target.closest('dialog'))
        )
          return;
        close();
      },
      onFocus: (event: React.FocusEvent<HTMLElement>) => {
        if (
          event.target.matches(':focus-visible') &&
          !focusSuppressed.current &&
          !pending.current
        )
          setExpanded(true);
      },
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        ignoreClick.current = false;
        if (event.pointerType !== 'mouse')
          gesture.current = {
            x: event.clientX,
            y: event.clientY,
            claimed: false,
          };
      },
      onPointerMove: pointerMove,
      onPointerUp: pointerUp,
      onPointerCancel: () => {
        gesture.current = undefined;
      },
      onClickCapture: (event: React.MouseEvent) => {
        if (ignoreClick.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        ignoreClick.current = false;
        if (event.key === 'Escape') {
          event.stopPropagation();
          close(true);
        }
        if (event.key === 'Tab') {
          focusSuppressed.current = false;
          suppressed.current = false;
          if (!expanded) return;
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>(
              'button:not(:disabled):not([hidden])',
            ),
          );
          const first = buttons[0],
            last = buttons.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          }
          if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      },
    },
    expand: () => {
      suppressed.current = false;
      focusSuppressed.current = false;
      setExpanded(true);
    },
  };
}
