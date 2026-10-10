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
};
type FocusRequest = Readonly<
  { kind: 'role'; roleId: string } | { kind: 'catalog' }
>;

/** Restore a canceled row or the catalog only after reconciliation releases the lock.
 * The owner stays mounted across close/reopen; detached or disabled targets fall
 * back to refresh/close, including terminal session feedback.
 */
export function useRoleDeletionFocus({ open, catalog, presentation }: Context) {
  const { deletion, intent: currentIntent } = presentation;
  const field = useRef<HTMLInputElement>(null);
  const confirmationField = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const deleteActions = useRef(new Map<string, HTMLButtonElement>());
  const focusRequest = useRef<FocusRequest | undefined>(undefined);
  const deletionErrorCode = deletion.error?.code;

  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);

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
    refreshButton,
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
  const { closeButton, refreshButton, deleteActions, focusRequest } = refs;
  useEffect(() => {
    if (!open || currentIntent || deletion.busy) return;
    const request = focusRequest.current;
    if (!request) return;
    const target =
      request.kind === 'role'
        ? deleteActions.current.get(request.roleId)
        : refreshButton.current;
    const fallback = refreshButton.current ?? closeButton.current;
    const focusTarget =
      target?.isConnected && !target.disabled ? target : fallback;
    if (focusTarget?.isConnected && !focusTarget.disabled) {
      focusTarget.focus();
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
