import { useEffect, useState } from 'react';
import type { ProfileSummariesReader } from '../profile/gatewayProfileNames';
import { getActiveSession } from '../auth/activeSession';
import { privateCallLabel, usePrivateCallState } from './provider';
import type { PrivateCallSession } from './session';

/** Names enrich an already authorized call; a failed profile read never hides
 * incoming controls. Reads and late responses retire with this login/call.
 */
export function usePrivateCallPresentation(
  owner: PrivateCallSession,
  names: ProfileSummariesReader,
) {
  const state = usePrivateCallState(owner);
  const call = state.call;
  const ownId = getActiveSession()?.identity.userId;
  const other = ownId === call?.caller_id ? call?.callee_id : call?.caller_id;
  const [person, setPerson] = useState<{
    id: string;
    name: string;
    avatarUrl: string | null;
  } | null>(null);
  useEffect(() => {
    if (!other) return;
    const controller = new AbortController();
    void names([other], controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          const summary = rows.get(other);
          setPerson({
            id: other,
            name: summary?.displayName ?? 'Contacto privado',
            avatarUrl: summary?.avatarUrl ?? null,
          });
        }
      })
      .catch(() => {
        /* Name enrichment is optional; call controls retain their fallback. */
      });
    return () => controller.abort();
  }, [other, names, owner]);
  return {
    state,
    label: privateCallLabel(state),
    name: person && person.id === other ? person.name : 'Contacto privado',
    avatarUrl: person && person.id === other ? person.avatarUrl : null,
  };
}
