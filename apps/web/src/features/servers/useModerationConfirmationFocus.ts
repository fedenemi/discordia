import { useEffect, useRef } from 'react';

/** Focus an inline confirmation without trapping navigation or changing intent.
 * Cancel and success return to the invoking row, or a stable catalog control if
 * the row disappeared. Hiding administration preserves the operation and leaves
 * focus to the workspace navigation instead of pulling it into hidden content.
 */
export function useModerationConfirmationFocus(
  open: boolean,
  selectedId: string | undefined,
  action: 'ban' | 'mute' | 'revoke' | 'kick',
) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = panel.current;
    if (!open || !selectedId || !element) return;
    const owner = element.closest('.moderation-panel');
    const previous =
      owner?.querySelector(
        `[data-moderation-${action}="${CSS.escape(selectedId)}"]`,
      ) ?? document.activeElement;
    element.focus();
    return () => restoreModerationFocus(element, previous);
  }, [open, selectedId, action]);
  return panel;
}

function restoreModerationFocus(
  element: HTMLElement,
  previous: Element | null,
) {
  const owner = element.closest('.moderation-panel');
  if (!owner?.isConnected || owner.closest('[hidden]')) return;
  const active = document.activeElement;
  if (active !== document.body && !element.contains(active)) return;
  if (
    previous instanceof HTMLElement &&
    previous !== document.body &&
    previous.isConnected &&
    !previous.matches(':disabled') &&
    !previous.closest('[hidden]')
  ) {
    previous.focus();
    return;
  }
  owner
    .querySelector<HTMLButtonElement>(
      '[data-ban-refresh]:not(:disabled), [data-moderation-refresh]:not(:disabled), button[aria-pressed="true"]:not(:disabled)',
    )
    ?.focus();
}
