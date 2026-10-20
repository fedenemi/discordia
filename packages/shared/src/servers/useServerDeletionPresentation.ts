/** Shared presentation ownership for the two current deletion UIs. Platform
 * components retain rendering, storage and resource effects; this module keeps
 * restored references inert and consent scoped to the selected workspace.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ServerDeletionRecoveryStore } from './serverDeletion';
import { useServerDeletion } from './useServerDeletion';

function loginKey() {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}|${identity.sessionId}` : '';
}

/** Never start a status request when reading device references. A replaced login
 * immediately hides the previous account's records, even if storage ignores
 * cancellation; token renewal leaves the logical owner intact.
 */
function useRecoveryReferences(
  store: ServerDeletionRecoveryStore,
  key: string,
) {
  const [references, setReferences] = useState({
    key,
    ids: [] as readonly string[],
    error: false,
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    if (key)
      void Promise.resolve()
        .then(() => store.read(key.split('|')[0]))
        .then(
          (ids) => {
            if (live) setReferences({ key, ids, error: false });
          },
          () => {
            if (live) setReferences({ key, ids: [], error: true });
          },
        );
    return () => {
      live = false;
    };
  }, [key, store, attempt]);
  return {
    restored: references.key === key ? references.ids : [],
    storageError: references.key === key && references.error,
    reload: () => setAttempt((value) => value + 1),
  };
}

/** Retain each opened intent above detail withdrawal so pending/completed
 * operation identity survives as a recovery card. UUID restoration alone carries
 * neither a command request nor terminal knowledge.
 */
export function useServerDeletionWorkspace(store: ServerDeletionRecoveryStore) {
  const key = useSyncExternalStore(subscribeToSession, loginKey, () => '');
  const references = useRecoveryReferences(store, key);
  const [opened, setOpened] = useState({
    key,
    ids: [] as readonly string[],
    request: null as { id: string; serial: number } | null,
  });
  const current = opened.key === key ? opened : { ids: [], request: null };
  return {
    ...references,
    identityKey: key,
    ids: [...new Set([...references.restored, ...current.ids])],
    request: current.request,
    requestDeletion: (id: string) =>
      setOpened((previous) => ({
        key,
        ids: [...new Set([...(previous.key === key ? previous.ids : []), id])],
        request: { id, serial: (previous.request?.serial ?? 0) + 1 },
      })),
  };
}

/** Closing or navigating aborts unaccepted consent; it cannot undo a sent
 * command. Accepted intents keep the same underlying hook for monotonic recovery.
 * Platforms only bind the returned visibility and actions to their controls.
 */
export function useServerDeletionPresentation(
  form: ReturnType<typeof useServerDeletion>,
  selected: string | undefined,
  requestSerial: number,
  restored: boolean,
  route: string | undefined = selected,
) {
  const { serverId, phase, operation, checking, cancel, open } = form;
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [recoveryNeeded, setRecoveryNeeded] = useState(false);
  const previousSelection = useRef(route);
  useEffect(() => {
    if (!requestSerial) return;
    setDismissed(false);
    setVisible(true);
    void open();
  }, [requestSerial, open]);
  useEffect(() => {
    // Closing consent must not hide a saved locator after an uncertain command.
    if (phase === 'outcome_uncertain') setRecoveryNeeded(true);
    const changed = previousSelection.current !== route;
    previousSelection.current = route;
    if (operation) setVisible(false);
    if (
      (visible && !operation && (selected !== serverId || changed)) ||
      (changed && checking)
    ) {
      cancel();
      setVisible(false);
    }
  }, [serverId, phase, selected, route, visible, operation, checking, cancel]);
  return {
    visible,
    cancel: () => {
      cancel();
      setVisible(false);
    },
    feedback:
      !dismissed &&
      !visible &&
      Boolean(operation || recoveryNeeded || restored),
    dismiss: () => {
      cancel();
      setDismissed(true);
    },
  };
}
