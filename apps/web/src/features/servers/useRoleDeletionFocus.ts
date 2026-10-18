import { useEffect, useRef } from 'react';
import {
  type useRoleCatalog,
  type useRoleDeletionPresentation,
} from '@discordia/shared';
type Presentation = ReturnType<typeof useRoleDeletionPresentation>;
type Context = {
  open: boolean;
  catalog: ReturnType<typeof useRoleCatalog>;
  presentation: Presentation;
  focusOnOpen?: boolean;
};
type FocusRequest = Readonly<
  { kind: 'role'; roleId: string } | { kind: 'catalog' }
>;

/** Restore a canceled row or the catalog only after reconciliation releases the lock.
 * The owner stays mounted across close/reopen; detached or disabled targets fall
 * back to the catalog/close or the inline panel, including terminal session feedback.
 * Inline administration keeps the host's section focus on entry; confirmation
 * and reconciliation still move focus to their relevant controls.
 */
export function useRoleDeletionFocus({
  open,
  catalog,
  presentation,
  focusOnOpen = true,
}: Context) {
  const { deletion, intent: currentIntent } = presentation;
  const field = useRef<HTMLInputElement>(null);
  const confirmationField = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const catalogRef = useRef<HTMLElement>(null);
  const deleteActions = useRef(new Map<string, HTMLButtonElement>());
  const focusRequest = useRef<FocusRequest | undefined>(undefined);
  const deletionErrorCode = deletion.error?.code;

  useEffect(() => {
    if (open && focusOnOpen) field.current?.focus();
  }, [open, focusOnOpen]);

  useEffect(() => {
    if (open && currentIntent) confirmationField.current?.focus();
  }, [currentIntent?.id, open]);

  useEffect(() => {
    if (
      deletion.deleted ||
      deletionErrorCode === 'version_conflict' ||
      deletionErrorCode === 'default_role' ||
      deletionErrorCode === 'unavailable'
    )
      focusRequest.current = { kind: 'catalog' };
  }, [deletion.deleted?.id, deletionErrorCode]);

  const refs = {
    field,
    confirmationField,
    closeButton,
    panel,
    catalog: catalogRef,
    deleteActions,
    focusRequest,
  };
  useRestoreRoleFocus({ open, catalog, presentation }, refs);
  return refs;
}

function useRestoreRoleFocus(
  { open, catalog, presentation }: Context,
  refs: ReturnType<typeof useRoleDeletionFocus>,
) {
  const { deletion, roles, intent: currentIntent } = presentation;
  const {
    closeButton,
    catalog: catalogRef,
    deleteActions,
    focusRequest,
  } = refs;
  useEffect(() => {
    if (!open || currentIntent || deletion.busy) return;
    const request = focusRequest.current;
    if (!request) return;
    const target =
      request.kind === 'role'
        ? deleteActions.current.get(request.roleId)
        : catalogRef.current;
    const fallback = catalogRef.current ?? closeButton.current;
    const focusTarget =
      target?.isConnected && !target.matches(':disabled') ? target : fallback;
    if (focusTarget?.isConnected && !focusTarget.matches(':disabled')) {
      focusTarget.focus();
      focusRequest.current = undefined;
    } else if (refs.panel.current?.isConnected) {
      refs.panel.current.focus();
      focusRequest.current = undefined;
    }
  }, [
    catalog.error,
    catalog.loading,
    currentIntent,
    deletion.busy,
    deletion.deleted,
    deletion.error,
    open,
    roles,
    refs,
  ]);
}
