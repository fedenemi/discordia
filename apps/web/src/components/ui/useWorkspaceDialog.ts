import { useLayoutEffect, useRef, useState } from 'react';
import './workspace-dialog.css';

/** Keep native focus containment and scroll locking until the exit finishes.
 * A trigger hidden by a collapsed sidebar returns focus to its rail toggle. */
function openWorkspaceDialog(element: HTMLDialogElement) {
  const trigger = document.activeElement;
  const railToggle = document.querySelector<HTMLButtonElement>(
    '.server-rail button[aria-expanded]',
  );
  const overflow = document.body.style.overflow;
  element.showModal();
  document.body.style.overflow = 'hidden';
  return () => {
    element.close();
    document.body.style.overflow = overflow;
    if (
      trigger instanceof HTMLElement &&
      trigger !== document.body &&
      trigger.isConnected &&
      trigger.getClientRects().length
    ) {
      trigger.focus();
    } else if (railToggle?.isConnected) railToggle.focus();
  };
}

/** A bounded fallback also dismisses when a transition is interrupted or omitted.
 * Changing to reduced motion completes immediately; reopening cancels this exit. */
function waitForWorkspaceExit(element: HTMLDialogElement, finish: () => void) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const complete = () => {
    stop();
    finish();
  };
  const ended = (event: TransitionEvent) => {
    if (
      event.target === element &&
      event.propertyName === 'opacity' &&
      !event.pseudoElement
    )
      complete();
  };
  const preferenceChanged = () => {
    if (reduced.matches) complete();
  };
  // The CSS exit lasts 140 ms; allow one final frame before the fallback.
  const timer = window.setTimeout(complete, 190);
  function stop() {
    window.clearTimeout(timer);
    element.removeEventListener('transitionend', ended);
    reduced.removeEventListener('change', preferenceChanged);
  }
  element.addEventListener('transitionend', ended);
  reduced.addEventListener('change', preferenceChanged);
  preferenceChanged();
  return stop;
}

/** Route changes request an exit while the top layer and form state remain
 * mounted. Only a completed dismissal releases focus and discards form state. */
export function useWorkspaceDialog(open: boolean) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const backdropPress = useRef(false);
  const restore = useRef<(() => void) | undefined>(undefined);
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (open) {
      if (!element.open) restore.current = openWorkspaceDialog(element);
      setPresent(true);
      heading.current?.focus();
    } else if (element.open) {
      return waitForWorkspaceExit(element, () => {
        restore.current?.();
        restore.current = undefined;
        setPresent(false);
      });
    }
  }, [open]);
  useLayoutEffect(() => () => restore.current?.(), []);
  return { dialog, heading, backdropPress, present: open || present };
}
